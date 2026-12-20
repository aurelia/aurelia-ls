import type { SemanticRouterMigrationKind, SemanticRouterMigrationSource } from '../api/router-migration.js';
import type { ImperativeNavigationInput, ImperativeNavigationValue } from './imperative-types.js';
import type { RouterLinkSlot, RouterOptionsModel } from './model.js';
import type { IdentityHandle } from '../kernel/handles.js';
import type { Placement } from './migration-context.js';

/** The same decoded value can occupy different authoring slots and routing contexts. */
export interface MigrationInput {
  readonly kind: SemanticRouterMigrationKind;
  readonly operation: string;
  readonly text: string;
  readonly source: SemanticRouterMigrationSource;
  readonly owner: string | null;
  readonly ownerIdentity?: IdentityHandle | null;
  readonly ownerSource: SemanticRouterMigrationSource | null;
  readonly placement: Placement | null;
  readonly options: RouterOptionsModel | null;
  readonly context: ImperativeNavigationInput['context'];
  readonly queryParams?: ImperativeNavigationInput['queryParams'];
  readonly slot: RouterLinkSlot | null;
  readonly value: ImperativeNavigationValue;
  readonly excluded?: 'not-ours' | 'gap' | 'unknown';
  readonly reason?: string | null;
  readonly contract?: boolean;
  /** Source proof for the call, including unsupported navigation options.
   * Never authorizes a change to the call or a stronger destination claim. */
  readonly call?: ImperativeNavigationInput;
  readonly bound?: boolean;
  readonly companionParams?: boolean;
  readonly compound?: boolean;
  readonly customAttribute?: boolean;
  /** An actual compiler refusal, not an inferred no-route result. */
  readonly bindingError?: string;
  /** The selected load writes the component property rather than a DOM attribute. */
  readonly customReceiver?: boolean;
  /** A reviewable expression need not be an independently editable source. */
  readonly editProblem?: string;
  readonly native?: 'browser' | 'download' | 'new-window' | 'non-anchor' | 'native-href' | 'document-href' | 'disabled-href';
}

export function openValue(reason: string): ImperativeNavigationValue {
  return { kind: 'unknown', reason };
}
