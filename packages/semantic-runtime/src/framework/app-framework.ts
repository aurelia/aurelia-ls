import type { TypeSystemProject } from '../type-system/project.js';
import type ts from 'typescript';
import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { TemplateCompilerTarget } from '../compiler-target.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { standardConfigurationImporters } from './standard-configuration.js';
import type { AppRoot } from '../configuration/app-root.js';
import type { ConfigurationKernelEmission } from '../configuration/configuration-kernel-emitter.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import type { RouterOptionsModel } from '../router/model.js';
import type { SemanticRuntimeInputReadScope } from '../kernel/project-input.js';
import { frameworkEntryInspector } from './build-identity.js';
import type { FrameworkPackageGraph } from './installed-packages.js';
import type { ViteRemap } from '../resources/vite-resolution.js';
import { frameworkRules, resourceMetadataRules, selectFramework, withRegisteredRouter } from './release-rules.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  frameworkRuleEnabled,
  type SemanticFrameworkBuild,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
} from './versions.js';

export interface AppFrameworkContexts {
  readonly project: SemanticFrameworkSelection;
  readonly pendingSpelling?: ReadonlySet<SemanticFrameworkBuild>;
  readonly divergentDeclarations?: ReadonlySet<string>;
  readonly packagesByRoot: ReadonlyMap<AppRoot, readonly SemanticFrameworkPackage[]>;
  readonly roots: ReadonlyMap<AppRoot, readonly SemanticFrameworkRule[]>;
  readonly distinctKeys?: ReadonlyMap<AppRoot, ReadonlySet<string>>;
  /** Exact default admissions, not a second selection from the caller's imports. */
  readonly defaultConstructors?: ReadonlyMap<ts.NewExpression, AppRoot | null>;
}

/** Decorator metadata belongs to the runtime-html instance that supplies
 * the decorator, not necessarily the compiler selected by an app root. */
export function resourceMetadataForSource(
  graph: FrameworkPackageGraph,
  typeSystem: TypeSystemProject,
  inputs: SemanticRuntimeInputReadScope,
  profile: SemanticFrameworkProfile,
  base: SemanticFrameworkProfile,
  remaps: readonly ViteRemap[],
) {
  const entries = graph.forCommands(remaps, typeSystem, inputs)(graph.packages).packages
    .filter(row => row.kind !== 'type' && row.role === 'compiler'
      && (row.specifier === 'aurelia' || row.specifier === '@aurelia/runtime-html'));
  const byImporter = new Map<string, SemanticFrameworkPackage[]>();
  for (const row of entries) {
    const key = canonicalTypeSystemPath(row.importer);
    const list = byImporter.get(key);
    if (list) list.push(row);
    else byImporter.set(key, [row]);
  }
  function select(rows: readonly SemanticFrameworkPackage[]) {
    const owners = new Set(rows.filter(row => row.name === '@aurelia/runtime-html')
      .map(row => row.runtimeFile ?? row.manifest));
    const uncertain = rows.some(row => row.viteRemap || row.viteAliasRisk || row.status !== 'resolved');
    const owner = !uncertain && owners.size === 1 ? owners.values().next().value : null;
    return {
      metadataOwner: owner ? canonicalTypeSystemPath(owner) : null,
      ...resourceMetadataRules(profile, rows, base),
    };
  }
  const project = select(entries);
  const singleOwner = project.metadataOwner != null;
  const fallback = { ...project, singleOwner };
  return (file: string) => {
    const imports = byImporter.get(canonicalTypeSystemPath(file));
    if (!imports) return fallback;
    const closure = [...imports];
    for (const row of imports) {
      const target = row.runtimeFile ?? row.resolvedFile;
      if (row.name === 'aurelia' && target) {
        closure.push(...byImporter.get(canonicalTypeSystemPath(target)) ?? []);
      }
    }
    return { ...select(closure), singleOwner };
  };
}

export type ResourceMetadataSelection = ReturnType<ReturnType<typeof resourceMetadataForSource>>;

/** Join the actual facade's constructor to its importing module. A decorated component in a
 * different package does not select the compiler for the app that renders it. */
export function selectAppFramework(
  store: KernelStoreReadView,
  project: ProjectBootFrame,
  graph: FrameworkPackageGraph,
  typeSystem: TypeSystemProject,
  inputs: SemanticRuntimeInputReadScope,
  profile: SemanticFrameworkProfile,
  configuration: ConfigurationKernelEmission,
  evaluation: StaticProjectEvaluationResult,
  tooling: readonly SemanticFrameworkRule[],
  remaps: readonly ViteRemap[] = [],
): AppFrameworkContexts {
  const active = project.projectConfiguration.frameworkProfile;
  const projectModules = graph.forCommands(remaps, typeSystem, inputs);
  // Only provisional compiler graphs lack the requested credential by
  // construction. Do not redefine the standing release selector for
  // callers supplying just the selected implementation.
  const provisional = (rules: readonly SemanticFrameworkRule[]) => !graph.pendingSpelling?.size ? rules
    : Object.freeze(rules.map(rule => rule.id === 'let-underscores' || rule.id === 'event-modifier-fallback'
      ? Object.freeze({ ...rule, unverifiedTarget: true as const }) : rule));
  const distinctKeys = new Map<AppRoot, ReadonlySet<string>>();
  const packagesByRoot = new Map<AppRoot, readonly SemanticFrameworkPackage[]>();
  const roots = new Map<AppRoot, readonly SemanticFrameworkRule[]>();
  const selected = new Set<SemanticFrameworkPackage>();
  const defaultConstructors = new Map<ts.NewExpression, AppRoot | null>();
  for (const root of configuration.appRoots) {
    const facade = configuration.aurelias.find(row => row.container.productHandle === root.container.productHandle);
    const file = sourceFileAddressForAddress(store, facade?.sourceAddressHandle ?? root.sourceAddressHandle);
    const admitted = standardConfigurationImporters(configuration, root, evaluation, node => {
      const previous = defaultConstructors.get(node);
      defaultConstructors.set(node, previous === undefined || previous === root ? root : null);
    });
    const imports = graph.forApp(admitted, file == null ? null : sourceFileAddressHostPath(project.workspaceRootDir, file));
    for (const row of imports) selected.add(row);
    const { packages: edges, splits } = projectModules(imports);
    if (splits.size) distinctKeys.set(root, splits);
    packagesByRoot.set(root, edges);
    roots.set(root, provisional(Object.freeze(frameworkRules(profile, edges, undefined, active, tooling))));
  }
  const { packages: all } = projectModules(graph.packages, roots.size ? [...selected] : graph.packages);
  const packages = roots.size === 0 ? all : Object.freeze(all.map((row, i) =>
    row.role === 'compiler' && !selected.has(graph.packages[i]!) ? Object.freeze({ ...row, role: 'other' as const }) : row));
  const selection = selectFramework(profile, packages, active, tooling);
  const projected = graph.pendingSpelling?.size ? Object.freeze({ ...selection, rules: provisional(selection.rules) }) : selection;
  return { project: projected, roots, packagesByRoot, defaultConstructors, distinctKeys,
    pendingSpelling: graph.pendingSpelling, divergentDeclarations: graph.divergentDeclarations };
}

/** Complete the exact importer and provider decisions already made by
 * selectAppFramework. No new search, registration or compiler policy. */
export function completeSpelling(
  contexts: AppFrameworkContexts, inputs: SemanticRuntimeInputReadScope,
  active: SemanticFrameworkProfile, tooling: readonly SemanticFrameworkRule[],
): AppFrameworkContexts {
  const pending = contexts.pendingSpelling;
  if (!pending?.size) return contexts;
  const inspect = frameworkEntryInspector(inputs);
  const completed = new Map<SemanticFrameworkPackage, SemanticFrameworkPackage>();
  const check = (edges: readonly SemanticFrameworkPackage[]) => Object.freeze(edges.map(row => {
    if (!row.build || !pending.has(row.build)) return row;
    let result = completed.get(row);
    if (!result) completed.set(row, result = inspect(row));
    return result;
  }));
  const profile = contexts.project.profile;
  const packagesByRoot = new Map<AppRoot, readonly SemanticFrameworkPackage[]>();
  const roots = new Map<AppRoot, readonly SemanticFrameworkRule[]>();
  for (const [root, packages] of contexts.packagesByRoot) {
    const checked = check(packages);
    packagesByRoot.set(root, checked);
    roots.set(root, Object.freeze(frameworkRules(profile, checked, undefined, active, tooling)));
  }
  const project = selectFramework(profile, check(contexts.project.packages), active, tooling);
  return { ...contexts, project, roots, packagesByRoot, pendingSpelling: undefined };
}

/** Use the router owner's per-registration identity and recognizer checks.
 * The project can report one installed release only if those registrations
 * and their respective app runtimes agree on the version. */
export function withRouterRegistrations(
  contexts: AppFrameworkContexts,
  registrations: readonly RouterOptionsModel[],
): SemanticFrameworkSelection {
  const { project, packagesByRoot } = contexts;
  if (project.profile !== 'installed' || registrations.length === 0) return project;
  const registered = new Set(registrations.map(row => row.appRoot.productHandle));
  const versions = new Set(registrations.map(row => row.installedRouterVersion));
  for (const [root, packages] of packagesByRoot) {
    if (!registered.has(root.productHandle)) continue;
    for (const row of packages) {
      if (row.role === 'compiler' && row.name === '@aurelia/runtime-html' && row.kind !== 'type') versions.add(row.version);
    }
  }
  const issue = registrations.find(row => row.registrationProblem != null)?.registrationProblem;
  return withRegisteredRouter(project, registrations[0]!.installedRouterVersion,
    issue ?? (versions.size > 1 ? 'mixed installed versions at router registrations' : null));
}

/** The existing post-RC wire is a paired implementation. A partial rollover cannot grant it. */
export function compilerTargetForRules(
  rules: readonly SemanticFrameworkRule[] | undefined,
  fallback: TemplateCompilerTarget,
): TemplateCompilerTarget {
  if (rules == null) return fallback;
  return ['linked-else', 'native-text', 'optional-ancestor'].every(id => frameworkRuleEnabled(rules, id, false))
    ? 'post-rc2-preview' : 'rc2';
}

/** Check *before* front-door carry. Runtime carry alone is too late to retire stale instructions. */
export function frameworkInputKey(contexts: AppFrameworkContexts, bodyOnly = false): string {
  const { profile, revision } = contexts.project;
  // Conditional distributions qualify reads but never change lowering.
  // Keep the entire selected graph, loader and declaration evidence.
  const packages = !bodyOnly ? contexts.project.packages : contexts.project.packages.map(row => !row.build ? row
    : { ...row, build: { state: row.build.state, matches: row.build.matches } });
  return JSON.stringify([profile, revision, packages, [...(contexts.divergentDeclarations ?? [])], ...Array.from(contexts.roots, ([root, rules]) => [
    root.productHandle, rules.map(row => row.state), [...(contexts.distinctKeys?.get(root) ?? [])],
  ])]);
}
