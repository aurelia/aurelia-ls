import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { TemplateCompilerTarget } from '../compiler-target.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { standardConfigurationImporters } from './standard-configuration.js';
import type { AppRoot } from '../configuration/app-root.js';
import type { ConfigurationKernelEmission } from '../configuration/configuration-kernel-emitter.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import type { FrameworkPackageGraph } from './installed-packages.js';
import { selectFramework } from './release-rules.js';
import {
  frameworkRuleEnabled,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
} from './versions.js';

export interface AppFrameworkContexts {
  readonly project: SemanticFrameworkSelection;
  readonly packagesByRoot: ReadonlyMap<AppRoot, readonly SemanticFrameworkPackage[]>;
  readonly roots: ReadonlyMap<AppRoot, readonly SemanticFrameworkRule[]>;
}

/** Join the actual facade's constructor to its importing module. A decorated component in a
 * different package does not select the compiler for the app that renders it. */
export function selectAppFramework(
  store: KernelStoreReadView,
  project: ProjectBootFrame,
  graph: FrameworkPackageGraph,
  profile: SemanticFrameworkProfile,
  configuration: ConfigurationKernelEmission,
  evaluation: StaticProjectEvaluationResult,
): AppFrameworkContexts {
  const active = project.projectConfiguration.frameworkProfile;
  const packagesByRoot = new Map<AppRoot, readonly SemanticFrameworkPackage[]>();
  const roots = new Map<AppRoot, readonly SemanticFrameworkRule[]>();
  const selected = new Set<SemanticFrameworkPackage>();
  for (const root of configuration.appRoots) {
    const facade = configuration.aurelias.find(row => row.container.productHandle === root.container.productHandle);
    const file = sourceFileAddressForAddress(store, facade?.sourceAddressHandle ?? root.sourceAddressHandle);
    const admitted = standardConfigurationImporters(configuration, root, evaluation);
    const edges = admitted.length > 0
      ? admitted.flatMap(specifier => graph.forImporter(specifier.getSourceFile().fileName, specifier.text))
      : file == null ? [] : graph.forImporter(sourceFileAddressHostPath(project.workspaceRootDir, file));
    packagesByRoot.set(root, edges);
    for (const row of edges) selected.add(row);
    roots.set(root, selectFramework(profile, edges, active).rules);
  }
  const packages = roots.size === 0 ? graph.packages : Object.freeze(graph.packages.map(row =>
    row.role === 'compiler' && !selected.has(row) ? Object.freeze({ ...row, role: 'other' as const }) : row));
  return { project: selectFramework(profile, packages, active), roots, packagesByRoot };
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
  return JSON.stringify([profile, revision, packages, ...Array.from(contexts.roots, ([root, rules]) => [
    root.productHandle, rules.map(row => row.state),
  ])]);
}
