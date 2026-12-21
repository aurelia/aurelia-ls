/** Editing profiles, not build-ABI promises. A development name always denotes the same revision. */
import { CANDIDATE_PROFILE, candidateRevision, FREEZE_PROFILE, freezeRevision, published, publishedProfiles } from './target-identities.js';

// Preserve the meaning of the original project setting, even when the proposal advances.
export const LATEST_ROUTER_MIGRATION_TARGET = 'redesign-2595-a46dfd2565' as const;
/** Frozen full-stack source. Neither its RC.2 manifest nor a shared entry selects this profile. */
export { CANDIDATE_PROFILE, FREEZE_PROFILE };
export type FullPreview = typeof FREEZE_PROFILE | typeof CANDIDATE_PROFILE;
export function isFullPreview(value: unknown): value is FullPreview {
  return value === FREEZE_PROFILE || value === CANDIDATE_PROFILE;
}
const routerSnapshots = ['redesign-2595', LATEST_ROUTER_MIGRATION_TARGET] as const;
export const SEMANTIC_ROUTER_MIGRATION_TARGETS = Object.freeze([...routerSnapshots, FREEZE_PROFILE, CANDIDATE_PROFILE] as const);
export type SemanticRouterMigrationTarget = typeof SEMANTIC_ROUTER_MIGRATION_TARGETS[number];

/** Only the historical overlays inherit their non-router rules from another profile. */
export function isRouterRedesignProfile(value: unknown): value is typeof routerSnapshots[number] {
  return routerSnapshots.some(target => target === value);
}

export function isRouterMigrationTarget(value: unknown): value is SemanticRouterMigrationTarget {
  return SEMANTIC_ROUTER_MIGRATION_TARGETS.some(target => target === value);
}

export type SemanticRouterEditTarget = typeof LATEST_ROUTER_MIGRATION_TARGET | FullPreview;
export function isRouterEditTarget(value: unknown): value is SemanticRouterEditTarget {
  return value === LATEST_ROUTER_MIGRATION_TARGET || isFullPreview(value);
}

const development = ['master-af62886741', ...SEMANTIC_ROUTER_MIGRATION_TARGETS] as const;
export const SEMANTIC_FRAMEWORK_TARGETS = Object.freeze([...published, ...development] as const);
export const SEMANTIC_FRAMEWORK_ACTIVE_PROFILES = Object.freeze(['installed', ...development] as const);
export type SemanticFrameworkTarget = typeof SEMANTIC_FRAMEWORK_TARGETS[number];
export type SemanticFrameworkProfile = 'installed' | SemanticFrameworkTarget;

const profiles = {
  installed: { label: 'Installed packages', revision: null },
  ...publishedProfiles,
  [FREEZE_PROFILE]: { label: 'Aurelia 2.0 preview (5ca34bb1f0, unreleased)', revision: freezeRevision },
  [CANDIDATE_PROFILE]: { label: 'Aurelia 2.0 candidate (5e3888dfe6, unreleased)', revision: candidateRevision },
  'master-af62886741': { label: 'Development: master at af62886741', revision: 'af62886741e5f4fbf6a7ca386565c163cd03e374' },
  'redesign-2595': { label: 'Router snapshot #2595 at 1f1641b78b (router only)', revision: '1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423' },
  'redesign-2595-a46dfd2565': { label: 'Router snapshot #2595 at a46dfd2565 (router only)', revision: 'a46dfd25650105672933a1769d71f0c33fce3a5c' },
} as const;

export function semanticFrameworkProfileLabel(profile: SemanticFrameworkProfile): string {
  return profiles[profile].label;
}

export function frameworkRevision(profile: SemanticFrameworkProfile): string | null {
  return profiles[profile].revision;
}

export function publishedFrameworkTarget(version: string | null): SemanticFrameworkTarget | null {
  return published.find(release => release === version) ?? null;
}

/** A PR build can advertise the previous release. The request contradicts
 * release selection but cannot establish which revision actually runs. */
export function isFrameworkPreviewRequest(requested: string | null | undefined): boolean {
  if (requested == null || !/^\s*https?:/iu.test(requested)) return false;
  try {
    const host = new URL(requested).hostname;
    return host === 'pkg.pr.new' || host === 'pkg.pr.new.';
  } catch {
    return false;
  }
}

/** Call only at an admitted registration. An implicit target must come from *that* package edge. */
export function selectRouterTarget(version: string | null, profile: SemanticFrameworkProfile): SemanticFrameworkTarget | null {
  return profile === 'installed' ? publishedFrameworkTarget(version) : profile;
}

/** Identity of the selected implementation text, not the package as a whole.
 * The same file can appear in more than one release. */
export interface SemanticFrameworkBuild {
  readonly state: 'matched' | 'conflict' | 'unrecognized' | 'unavailable';
  /** All identical entry files, including unreleased references. Not a package identity. */
  readonly matches: readonly string[];
  /** Conditional JS files checked in this package, relative to its manifest. */
  readonly variantFiles?: readonly string[];
  readonly reason: string;
  /** Entry settings or other published entries with different or missing
   * content. Not evidence of which branch a bundler executed. */
  readonly variantIssues?: readonly string[];
}

export interface SemanticFrameworkPackage {
  /** Absolute importing file, never the checker's potentially merged declaration owner. */
  readonly importer: string;
  readonly specifier: string;
  readonly mode: 'import' | 'require' | null;
  readonly role: 'compiler' | 'tooling' | 'router' | 'other';
  readonly kind: 'value' | 'type' | 'dependency';
  /** Range or npm alias from the importing package, not the installed version. */
  readonly requested: string | null;
  /** The importing manifest explicitly requests a PR build. The URL itself is private. */
  readonly previewRequest?: true;
  /** The checker-mapped JS candidate disagrees with a bare package lookup. */
  readonly tsRemap?: true;
  /** Vite aliases, root deduplication or link policy can redirect this import. No package is executed. */
  readonly viteRemap?: 'build' | 'serve' | 'both';
  /** An alias's anchored prefix covers this import but the full match is unproved. */
  readonly viteAliasRisk?: 'build' | 'serve' | 'both';
  readonly name: string | null;
  readonly version: string | null;
  readonly manifest: string | null;
  readonly linked: boolean;
  readonly resolvedFile: string | null;
  /** Conditional JavaScript candidate; does not establish execution or registration. */
  readonly runtimeFile: string | null;
  /** Absent on type-only edges and packages outside the published catalog. */
  readonly build?: SemanticFrameworkBuild;
  /** Missing or divergent reference declarations relative to this manifest.
   * Neither the running JS nor proof of the checker's final symbol owner. */
  readonly declarationIssues?: readonly string[];
  /** Review only. Catalogued files missing or different from the frozen
   * preview, not differences from the advertised release. */
  readonly freezeDifferences?: readonly string[];
  /** Review only. Missing or divergent entries relative to the candidate, not the freeze. */
  readonly candidateDifferences?: readonly string[];
  readonly status: 'resolved' | 'missing' | 'unknown' | 'unsupported' | 'mismatch';
}

export interface SemanticFrameworkRule {
  readonly id: string;
  readonly basis?: 'installed' | 'explicit';
  /** The selected spelling can be described, but not used to authorize an
   * edit when another runtime entry could bind the same name differently. */
  readonly unverifiedTarget?: true;
  readonly state: 'enabled' | 'disabled' | 'unknown';
  readonly explanation: string;
}

/** A proven occurrence of a shared source. The key denotes the same
 * authored context across profiles. Labels are for people, never pairing. */
export interface SemanticFrameworkPlacement {
  readonly key: string;
  readonly label: string;
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
}

/** A site selected by the semantic owner. Absolute path and half-open UTF-16 offsets. */
export interface SemanticFrameworkObservation {
  /** Optional comparison-only consequence, never part of site or value identity. */
  readonly impact?: string;
  readonly placement?: SemanticFrameworkPlacement;
  /** This selected let spelling can be compared but cannot establish rename authority. */
  readonly unverifiedTarget?: true;
  readonly rule: string;
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
  readonly state: 'known' | 'unknown';
  /** Stable behavior identity independent of presentation and profile names. */
  readonly value: string;
  readonly message: string;
}

export interface SemanticFrameworkSelection {
  readonly profile: SemanticFrameworkProfile;
  /** Source revision of the explicit interpretation, never a claim about installed bytes. */
  readonly revision: string | null;
  readonly label: string;
  readonly packages: readonly SemanticFrameworkPackage[];
  readonly rules: readonly SemanticFrameworkRule[];
  readonly observations: readonly SemanticFrameworkObservation[];
  readonly summary: string;
}

/** Keep the existing editing baseline for open inputs, without claiming verified behavior. */
export function frameworkRuleEnabled(
  rules: readonly SemanticFrameworkRule[] | undefined,
  id: string,
  fallback: boolean,
): boolean {
  const state = rules?.find(rule => rule.id === id)?.state;
  return state === 'enabled' || ((state == null || state === 'unknown') && fallback);
}
