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
import type { FrameworkPackageGraph } from './installed-packages.js';
import { viteRemapFor, type ViteRemap } from '../resources/vite-resolution.js';
import { frameworkRules, resourceMetadataRules, selectFramework, withRegisteredRouter } from './release-rules.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  frameworkRuleEnabled,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
} from './versions.js';

export interface AppFrameworkContexts {
  readonly project: SemanticFrameworkSelection;
  readonly divergentDeclarations?: ReadonlySet<string>;
  readonly packagesByRoot: ReadonlyMap<AppRoot, readonly SemanticFrameworkPackage[]>;
  readonly roots: ReadonlyMap<AppRoot, readonly SemanticFrameworkRule[]>;
  /** Exact default admissions, not a second selection from the caller's imports. */
  readonly defaultConstructors?: ReadonlyMap<ts.NewExpression, AppRoot | null>;
}

function annotateImports(graph: FrameworkPackageGraph, remaps: readonly ViteRemap[]) {
  const policies = remaps.filter(rule => 'preserveSymlinks' in rule);
  const imports = remaps.filter(rule => 'find' in rule);
  // Preserve product identity between the project and any app root
  // with the same reading. A different root can have a different path.
  const projected = new Map<SemanticFrameworkPackage, SemanticFrameworkPackage[]>();
  return (rows: readonly SemanticFrameworkPackage[], active = rows) => {
    if (!remaps.length) return rows;
    // Two roots can share a physical dependency but reach it through different
    // links. Contrast only the importers admitted by the selected app.
    const links = new Map<boolean, ReadonlySet<SemanticFrameworkPackage>>();
    for (const policy of policies) {
      for (const preserve of policy.preserveSymlinks == null ? [false, true] : [policy.preserveSymlinks]) {
        if (!links.has(preserve)) links.set(preserve, graph.linkDisagreements(active, preserve));
      }
    }
    return rows.map(edge => {
      if (edge.kind === 'type' || edge.role === 'tooling') return edge;
      const redirect = viteRemapFor(imports, edge.specifier, root => graph.disagreesWithDedupe(edge, root), command =>
        policies.some(rule => (rule.command === command || rule.command === 'both')
          && (rule.preserveSymlinks == null
            ? links.get(true)?.has(edge) || links.get(false)?.has(edge)
            : links.get(rule.preserveSymlinks)?.has(edge))));
      if (!redirect) return edge;
      const variants = projected.get(edge) ?? [];
      const known = variants.find(row => row.viteRemap === redirect.viteRemap && row.viteAliasRisk === redirect.viteAliasRisk);
      if (known) return known;
      const result = Object.freeze({ ...edge, ...redirect });
      variants.push(result);
      projected.set(edge, variants);
      return result;
    });
  };
}

/** Decorator metadata belongs to the runtime-html instance that supplies
 * the decorator, not necessarily the compiler selected by an app root. */
export function resourceMetadataForSource(
  graph: FrameworkPackageGraph,
  profile: SemanticFrameworkProfile,
  base: SemanticFrameworkProfile,
  remaps: readonly ViteRemap[],
) {
  const entries = annotateImports(graph, remaps)(graph.packages)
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
  profile: SemanticFrameworkProfile,
  configuration: ConfigurationKernelEmission,
  evaluation: StaticProjectEvaluationResult,
  tooling: readonly SemanticFrameworkRule[],
  remaps: readonly ViteRemap[] = [],
): AppFrameworkContexts {
  const active = project.projectConfiguration.frameworkProfile;
  const annotate = annotateImports(graph, remaps);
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
    const edges = annotate(imports);
    packagesByRoot.set(root, edges);
    roots.set(root, Object.freeze(frameworkRules(profile, edges, undefined, active, tooling)));
  }
  const all = annotate(graph.packages, roots.size ? [...selected] : graph.packages);
  const packages = roots.size === 0 ? all : Object.freeze(all.map((row, i) =>
    row.role === 'compiler' && !selected.has(graph.packages[i]!) ? Object.freeze({ ...row, role: 'other' as const }) : row));
  return { project: selectFramework(profile, packages, active, tooling), roots, packagesByRoot, defaultConstructors,
    divergentDeclarations: graph.divergentDeclarations };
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
export function frameworkInputKey(contexts: AppFrameworkContexts): string {
  const { profile, revision, packages } = contexts.project;
  return JSON.stringify([profile, revision, packages, [...(contexts.divergentDeclarations ?? [])], ...Array.from(contexts.roots, ([root, rules]) => [
    root.productHandle, rules.map(row => row.state),
  ])]);
}
