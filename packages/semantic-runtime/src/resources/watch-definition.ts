import type { FieldProvenance } from '../kernel/provenance.js';
import { auLink } from '../kernel/au-link.js';
import { type OpenSeam, OpenSeamReasonKind } from '../kernel/open-seam.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import type { KernelStore } from '../kernel/store.js';
import type { TemplateCompilableResourceDefinition } from './resource-definition.js';
import type { ResourceTargetReference } from './resource-reference.js';

export const enum WatchFlushMode {
  Async = 'async',
  Sync = 'sync',
}

export const enum WatchExpressionKind {
  PropertyKey = 'property-key',
  DependencyCollectionFunction = 'dependency-collection-function',
  Open = 'open',
}

export const enum WatchCallbackKind {
  MethodName = 'method-name',
  Function = 'function',
  Open = 'open',
}

export const enum WatchPropertyKeyKind {
  String = 'string',
  Number = 'number',
  Symbol = 'symbol',
  Open = 'open',
}

export type WatchDefinitionField =
  | 'expression'
  | 'callback'
  | 'flush';

export class WatchPropertyKeyDefinition {
  constructor(
    readonly kind: WatchPropertyKeyKind,
    readonly text: string | null,
    readonly number: number | null = null,
    readonly target: ResourceTargetReference | null = null,
  ) {}
}

export class WatchExpressionDefinition {
  constructor(
    readonly kind: WatchExpressionKind,
    readonly propertyKey: WatchPropertyKeyDefinition | null,
    readonly target: ResourceTargetReference | null = null,
  ) {}
}

export class WatchCallbackDefinition {
  constructor(
    readonly kind: WatchCallbackKind,
    readonly methodName: WatchPropertyKeyDefinition | null,
    readonly target: ResourceTargetReference | null = null,
  ) {}
}

@auLink('runtime-html:WatchDefinition')
export class WatchDefinition {
  constructor(
    readonly expression: WatchExpressionDefinition,
    readonly callback: WatchCallbackDefinition,
    readonly flush: WatchFlushMode,
    readonly fieldProvenance: readonly FieldProvenance<WatchDefinitionField>[] = [],
  ) {}
}

/** Unresolved entries do not appear in watches. Consult the materialization
 * of this definition, not an unrelated product on the same carrier. */
export function hasOpenWatchMetadata(
  store: KernelStore,
  resource: TemplateCompilableResourceDefinition,
  relevant?: (seam: OpenSeam) => boolean,
): boolean {
  const owner = resource.identityHandle ?? resource.sourceAddressHandle;
  const product = resource.productHandle;
  return owner != null && product != null && store.readMaterializationsByOwner(owner).some(record =>
    record.productHandles.includes(product) && record.openSeamHandles.some(handle => {
      const seam = store.readOpenSeam(handle);
      return seam?.reasonKinds.includes(OpenSeamReasonKind.ResourceWatchOpen) && (!relevant || relevant(seam));
    }));
}

/** Watch metadata stays on the controller type. It constrains parser
 * replacement and edits, not compiler lookup or the compiled root overlay.
 * A missing or mixed witness must still block compiler closure. */
export function isWatchOnlyDefinitionSeam(seam: OpenSeam | null | undefined): boolean {
  return seam?.seamKindKey === KernelVocabulary.Resource.OpenDefinitionField.key
    && seam.reasonKinds.length === 1 && seam.reasonKinds[0] === OpenSeamReasonKind.ResourceWatchOpen;
}

export const enum WatchContributionKind {
  Decorator = 'decorator',
  DefinitionObject = 'definition-object',
  StaticWatches = 'static-watches',
  InheritedMetadata = 'inherited-metadata',
}

export class WatchDefinitionContribution {
  constructor(
    readonly contributionKind: WatchContributionKind,
    readonly expression: WatchExpressionDefinition | null,
    readonly callback: WatchCallbackDefinition | null,
    readonly flush: WatchFlushMode | null,
    readonly fieldProvenance: readonly FieldProvenance<WatchDefinitionField>[] = [],
  ) {}
}
