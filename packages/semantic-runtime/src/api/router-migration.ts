import type { SemanticFrameworkProfile, SemanticFrameworkTarget, SemanticRouterMigrationTarget } from '../framework/versions.js';
import type { SemanticRuntimeInquiryProfile } from '../telemetry/inquiry-profile.js';
import type { SemanticRuntimePageInput, SemanticRuntimePagePolicy } from './contracts.js';

export const SEMANTIC_ROUTER_MIGRATION_STATUSES = Object.freeze(['changed', 'unchanged', 'unknown', 'not-ours', 'gap'] as const);
export const SEMANTIC_ROUTER_MIGRATION_KINDS = Object.freeze(['template', 'imperative', 'guard'] as const);
export type SemanticRouterMigrationStatus = typeof SEMANTIC_ROUTER_MIGRATION_STATUSES[number];
export type SemanticRouterMigrationKind = typeof SEMANTIC_ROUTER_MIGRATION_KINDS[number];

/** An exact authored locus: absolute host path, half-open UTF-16 offsets. */
export interface SemanticRouterMigrationSource {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
}

export interface SemanticRouterMigrationDestination {
  readonly component: string;
  readonly id: string | null;
  readonly match: 'id' | 'path' | 'component' | 'fallback';
  readonly parameters: Readonly<Record<string, string>>;
  readonly viewport: string | null;
  readonly declaration: SemanticRouterMigrationSource | null;
}

/** Separate navigation, rendered, copied and historical meanings. A missing field is not a successful match. */
export interface SemanticRouterMigrationOutcome {
  readonly destination: SemanticRouterMigrationDestination | null;
  readonly href: string | null;
  readonly address: string | null;
  readonly reload: SemanticRouterMigrationDestination | null;
  readonly copied: SemanticRouterMigrationDestination | null;
  readonly saved?: SemanticRouterMigrationDestination | null;
  readonly disposition: string;
  readonly summary: string;
}

export interface SemanticRouterMigrationAlternative {
  readonly value: string;
  readonly preserves: string;
  readonly tradeoff: string;
}

/** One assessed placement. Equal text or even equal source ranges do not imply equal owners. */
export interface SemanticRouterMigrationRow {
  readonly source: SemanticRouterMigrationSource;
  readonly kind: SemanticRouterMigrationKind;
  readonly operation: string;
  readonly text: string;
  readonly status: SemanticRouterMigrationStatus;
  readonly owner: string | null;
  readonly ownerSource: SemanticRouterMigrationSource | null;
  readonly placement?: string | null;
  readonly placementSource?: SemanticRouterMigrationSource | null;
  readonly registration: SemanticRouterMigrationSource | null;
  readonly installedVersion: string | null;
  readonly activeProfile: SemanticFrameworkTarget | null;
  readonly before: SemanticRouterMigrationOutcome | null;
  readonly after: SemanticRouterMigrationOutcome | null;
  readonly legacy: SemanticRouterMigrationOutcome | null;
  readonly reason: string;
  readonly alternatives: readonly SemanticRouterMigrationAlternative[];
  readonly manualChecks: readonly string[];
}

export interface SemanticRouterMigrationEntry extends SemanticRouterMigrationRow {
  /** Opaque project- and revision-specific key for this placement, independent of filters or page. */
  readonly id: string;
  /** Shared by all placements of the same authored operation in this inventory. */
  readonly siteId: string;
  /** Explicit limits on individual evidence fields, separate from row pagination. */
  readonly omissions: readonly string[];
}

export interface SemanticRouterMigrationRequest {
  readonly projectKey: string;
  readonly target: SemanticRouterMigrationTarget;
  readonly kind?: SemanticRouterMigrationKind;
  readonly status?: SemanticRouterMigrationStatus;
  readonly owner?: string;
  readonly source?: { readonly filePath: string; readonly offset?: number };
  readonly rowId?: string;
  readonly siteId?: string;
  readonly page?: SemanticRuntimePageInput;
  readonly pagePolicy?: SemanticRuntimePagePolicy;
  readonly inquiryProfile?: SemanticRuntimeInquiryProfile | null;
  readonly signal?: AbortSignal;
}

interface StatusCounts {
  readonly changed: number;
  readonly unchanged: number;
  readonly unknown: number;
  readonly notOurs: number;
  readonly gap: number;
}

/** Status and kind counts are per placement. A source may appear under several statuses. */
export interface SemanticRouterMigrationCounts extends StatusCounts {
  readonly rows: number;
  readonly sites: number;
  readonly sitesByStatus: StatusCounts;
  readonly template: number;
  readonly imperative: number;
  readonly guard: number;
}

export interface SemanticRouterMigrationResult {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly target: SemanticRouterMigrationTarget;
  readonly targetRevision: string;
  readonly activeProfile: SemanticFrameworkProfile;
  readonly revision: string;
  readonly totals: SemanticRouterMigrationCounts;
  readonly selected: SemanticRouterMigrationCounts;
  readonly pageCounts: SemanticRouterMigrationCounts;
  readonly rows: readonly SemanticRouterMigrationEntry[];
  readonly selectionProblem: 'row-not-found' | 'site-not-found' | null;
  readonly manualChecks: readonly string[];
  readonly summary: string;
}
