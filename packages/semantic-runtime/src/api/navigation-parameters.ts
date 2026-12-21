import type { SemanticFrameworkTarget } from '../framework/versions.js';
import type { SemanticNavigationContextRow } from './navigation-context.js';
import type { SemanticRouterMigrationKind, SemanticRouterMigrationSource as Source } from './router-migration.js';

/** Presentation only: avoid repeating likely credentials when explaining a read at
 * another site. Not a data classification or a redaction of the original source. */
export function sensitiveRoutingParameterKey(key: string): boolean {
  return /(?:password|passwd|passphrase|secret|token|credentials?|(?:api|access)[-_]?key|authorization|signature)$/iu.test(key);
}

/** One supplying route, independent of the source placement's owner chain. */
export interface SemanticNavigationParameterLevel {
  readonly depth: number;
  readonly component: string | null;
  /** Effective by-route bucket: config id or the context's friendly path. */
  readonly routeId: string | null;
  readonly pattern: string | null;
  /** Mount or matched path declaration. */
  readonly source: Source | null;
  /** Null value means a parameter in a retained, not newly traversed, route. */
  readonly path: readonly { readonly key: string; readonly value: string | null }[];
}

/** One contributor. Repeated query values form a single array, not append entries. */
export interface SemanticNavigationParameterValue {
  /** Index in the destination chain; never obtained from a URL segment count. */
  readonly depth: number;
  readonly origin: 'path' | 'query';
  readonly routeId: string | null;
  readonly value: string | readonly string[] | null;
}

export interface SemanticNavigationParameterResult {
  readonly key: string;
  /** A matched optional path populated the hook's own property with
   * undefined. It can shadow a query value even though values is empty. */
  readonly ownUndefined?: true;
  /** Flat strategies have one winner. Append is in return order.
   * For by-route, use each entry's routeId as its record key.
   * Null indicates insufficient evidence; [] is absent unless ownUndefined. */
  readonly values: readonly SemanticNavigationParameterValue[] | null;
  readonly reason: string | null;
}

/** A helper invocation or a view-model lifecycle input. An authored read
 * is not a prediction of which hooks will run or which instance is reused. */
export interface SemanticNavigationParameterRead {
  readonly source: Source;
  /** Exact method token when available for a follow-up inspection. */
  readonly method?: Source;
  readonly owner: string | null;
  readonly label: string | null;
  readonly ownership: 'direct' | 'inherited' | 'unmatched';
  /** Present together only for view-model hook arguments. */
  readonly hook?: 'canLoad' | 'loading';
  readonly channel?: 'params' | 'next.params';
  /** Keys statically accessed in source, not a claim that the code executed. */
  readonly usedKeys?: readonly string[];
  /** Local hook inputs never inherit parent path parameters. */
  readonly mergeStrategy: 'child-first' | 'parent-first' | 'append' | 'by-route' | 'local' | 'unknown';
  /** Explicit option, null for a default or an unproved option. */
  readonly includeQueryParams: boolean | null;
  readonly declaredKeys: readonly string[];
  readonly reason: string | null;
}

export interface SemanticNavigationParameterProjection extends SemanticNavigationParameterRead {
  /** Reader's own routing depth. Descendants do not supply parameters to their parent. */
  readonly depth: number;
  readonly includesQuery: boolean | null;
  readonly results: readonly SemanticNavigationParameterResult[];
}

export interface SemanticNavigationParameters {
  /** Destination chain, not necessarily the same as the authored placement. */
  readonly chain: readonly SemanticNavigationParameterLevel[];
  /** Ordered query fields for the instruction, not the current browser. */
  readonly query: readonly { readonly key: string; readonly value: string }[] | null;
  readonly reads: readonly SemanticNavigationParameterProjection[];
  readonly reason: string | null;
}

export interface SemanticNavigationHookContrast {
  readonly key: string;
  readonly hook: 'canLoad' | 'loading';
  readonly channel: 'params' | 'next.params';
  /** Preformatted scalar or repeated query, or the distinct markers absent / undefined.
   * Consumers must still escape these strings for their presentation surface. */
  readonly own: string;
  readonly fresh: string;
  readonly label: string | null;
}

function flatLiteral(read: SemanticNavigationParameterProjection, key: string): string | null {
  const result = read.results.find(item => item.key === key);
  if (!result?.values || result.reason || result.values.length > 1) return null;
  const supplied = result.values[0];
  if (!supplied) return result.ownUndefined ? 'undefined' : 'absent';
  return supplied.value == null ? null : JSON.stringify(supplied.value);
}

/** For one selected plan, contrast a key actually read in the hook with
 * the value available from a fresh helper on the same arriving component.
 * Neither a hook invocation nor an assignment to an existing field is implied. */
export function hookParameterContrast({ chain, reads }: SemanticNavigationParameters): SemanticNavigationHookContrast | null {
  const depth = chain.at(-1)?.depth;
  const local = reads.filter(r => r.depth === depth && r.ownership === 'direct' && r.owner && !r.reason);
  const helpers = local.filter(r => !r.hook && (r.mergeStrategy === 'child-first' || r.mergeStrategy === 'parent-first'));
  if (!helpers.length) return null;
  // Prefer the actual first argument over next.params when both contrast.
  for (const channel of ['params', 'next.params'] as const) {
    for (const hook of local) {
      if (hook.channel !== channel || !hook.hook || hook.mergeStrategy !== 'local') continue;
      for (const key of hook.usedKeys ?? []) {
        if (sensitiveRoutingParameterKey(key)) continue;
        const own = flatLiteral(hook, key);
        if (own == null) continue;
        for (const helper of helpers) {
          if (hook.owner !== helper.owner) continue;
          const fresh = flatLiteral(helper, key);
          if (fresh == null || fresh === own) continue;
          const label = helper.label && helper.label !== hook.hook && helpers.filter(r => r.label === helper.label).length === 1
            ? helper.label : null;
          return { key, hook: hook.hook, channel, own, fresh, label };
        }
      }
    }
  }
  return null;
}

export interface SemanticNavigationParameterOwner {
  readonly activeProfile: SemanticFrameworkTarget | null;
  readonly registration: Source | null;
  readonly chain: readonly SemanticNavigationParameterLevel[];
  readonly includesQuery: boolean | null;
  readonly reason: string | null;
}

export interface SemanticNavigationParameterIncoming {
  readonly source: Source;
  /** Exact operand if separately selectable. Never assume source.start is a cursor. */
  readonly selection?: Source;
  readonly text: string;
  readonly kind: SemanticRouterMigrationKind;
  readonly operation: string;
  readonly row: SemanticNavigationContextRow;
  /** The selected read in this specific placement. */
  readonly read: SemanticNavigationParameterProjection;
}

export interface SemanticNavigationParameterReader {
  readonly read: SemanticNavigationParameterRead;
  readonly key: string | null;
  readonly owners: readonly SemanticNavigationParameterOwner[];
  /** Examples only. Null on a lightweight description without a reverse search. */
  readonly incoming: readonly SemanticNavigationParameterIncoming[] | null;
  readonly reason: string | null;
}
