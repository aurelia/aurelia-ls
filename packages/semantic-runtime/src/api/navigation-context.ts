import type { SemanticFrameworkTarget } from '../framework/versions.js';
import type { SemanticNavigationParameters, SemanticNavigationParameterReader } from './navigation-parameters.js';
import type { SemanticRouterMigrationKind, SemanticRouterMigrationOutcome, SemanticRouterMigrationSource } from './router-migration.js';

/** One routing level, not one segment of the visible URL. */
export interface SemanticNavigationLevel {
  readonly depth: number;
  readonly label: string;
  readonly component: string | null;
  /** Authored mount or registration; never an inferred path position. */
  readonly source: SemanticRouterMigrationSource | null;
}

/** One placement under the active registration, prior to real application execution. */
export interface SemanticNavigationContextRow {
  readonly owner: string | null;
  readonly ownerSource: SemanticRouterMigrationSource | null;
  readonly placement: string | null;
  readonly placementSource: SemanticRouterMigrationSource | null;
  readonly activeProfile: SemanticFrameworkTarget | null;
  readonly installedVersion: string | null;
  readonly registration: SemanticRouterMigrationSource | null;
  /** Application root to containing route. It need not end in the class containing the call. */
  readonly chain: readonly SemanticNavigationLevel[];
  readonly receiver: 'template' | 'IRouter' | 'IContextRouter' | 'IRouteContext' | 'guard' | null;
  readonly explicitContext: boolean;
  readonly context: 'root' | 'owner' | 'parent' | 'unknown';
  /** Receiver or explicit context, before consuming path prefixes. */
  readonly origin: SemanticNavigationLevel | null;
  /** Actual first table consulted for this instruction. */
  readonly start: SemanticNavigationLevel | null;
  readonly prefix: 'relative' | 'parent' | 'absolute' | null;
  readonly parentSteps: number | null;
  readonly mode: 'path' | 'id' | 'component' | 'id-or-path' | null;
  /** Table supplying the proved destination; not necessarily the start. */
  readonly matched: SemanticNavigationLevel | null;
  readonly ancestor: boolean;
  readonly status: 'planned' | 'failure' | 'unknown' | 'native' | 'generated';
  readonly failureCode: string | null;
  readonly reason: string | null;
  /** Href, dispatch, written address and re-entry are independent facts. */
  readonly outcome: SemanticRouterMigrationOutcome | null;
  /** Present only for an active planned navigation with parameter evidence. */
  readonly parameters?: SemanticNavigationParameters;
}

/** An exact authored navigation occurrence, not a prediction of the current live route. */
export interface SemanticNavigationContext {
  /** Entire authored operation input, as in the placement inventory. */
  readonly source: SemanticRouterMigrationSource | null;
  /** Exact hoverable value or target token; null if no operation selected. */
  readonly selection: SemanticRouterMigrationSource | null;
  readonly kind: SemanticRouterMigrationKind | null;
  readonly operation: string | null;
  readonly text: string | null;
  readonly rows: readonly SemanticNavigationContextRow[];
  /** For getRouteParameters sites, kind is null and rows are empty. */
  readonly reader?: SemanticNavigationParameterReader;
  readonly reason: string | null;
}

/** An unresolved read does not invalidate a proved routing decision.
 * Only the separate migration review can authorize an edit. */
export function navigationLookupOpen(value: SemanticNavigationContext): boolean {
  return value.reader != null || value.reason != null || value.rows.some(row => row.status === 'unknown');
}

/** Completeness of this question, not of all possible visits. A known
 * failure is an answer, and a missing parameter is not an unknown value. */
export function navigationContextOpen(value: SemanticNavigationContext): boolean {
  const { reader } = value;
  if (!reader) return navigationLookupOpen(value) || value.rows.some(row => row.parameters?.reason != null);
  return value.reason != null || reader.reason != null || reader.read.reason != null
    || reader.owners.length === 0 || reader.owners.some(owner => owner.reason != null)
    || reader.incoming?.some(example => example.row.status === 'unknown' || example.read.reason != null) === true;
}
