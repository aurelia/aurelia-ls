import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';

/** Source for the authored argument or guard result (absolute path, UTF-16, half-open).
 * Decoded values and declaration locations are never substituted for the caller's range. */
export interface ImperativeNavigationSource {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
}

export interface ImperativeOwner {
  readonly ownerIdentity: IdentityHandle | null;
  readonly ownerName: string | null;
  /** A subclass can replace an instance service used by an inherited command. */
  readonly receiverOverride?: boolean;
  readonly ownerSource: ImperativeNavigationSource | null;
}

export interface ImperativeReceiver {
  /** View-model members actually consulted along the alias / injection chain. */
  readonly serviceMembers?: readonly string[];
  readonly receiver: 'IRouter' | 'IContextRouter' | 'IRouteContext';
  readonly context?: 'root' | 'parent';
  readonly deferred?: true;
  readonly contract?: true;
  /** Actual physical package, not the declaration chosen after checker package merging. */
  readonly routerManifest: string | null;
  readonly kernelManifest?: string;
  /** A non-null reason is a limitation on receiver proof, not a confirmed router call. */
  readonly reason: string | null;
}

interface StructuredTarget {
  readonly params: Readonly<Record<string, string>>;
  readonly viewport: string | null;
  readonly children: readonly ImperativeNavigationValue[];
  readonly hasParams?: boolean;
  readonly hasChildren?: boolean;
}

/** Preserve the distinct forms, including the slot in which a string occurs. */
export type ImperativeNavigationValue =
  | { readonly kind: 'string'; readonly value: string }
  | (StructuredTarget & {
    readonly kind: 'object';
    readonly slot: 'route' | 'component' | 'path';
    readonly value: string;
  })
  | (Partial<StructuredTarget> & {
    readonly kind: 'component';
    readonly name: string;
    readonly identity: IdentityHandle | null;
    readonly slot?: 'route' | 'component';
  })
  | { readonly kind: 'array'; readonly items: readonly ImperativeNavigationValue[]; readonly frozen?: true }
  | { readonly kind: 'invalid'; readonly fault: 'neither' | 'both' | 'path-and-route' | 'path-children'; readonly component?: string }
  | { readonly kind: 'unknown'; readonly reason: string };

/** Distinct public overload pairs. A boolean in the fourth slot alone
 * does not establish support for the fifth lazy-resolution flag. */
export type InstructionOverloads = 'third-true' | 'fourth-true' | 'independent-flags';

/** A call-shape observation, never evidence for evaluating or editing a navigation. */
export type ImperativeCallContract =
  | {
    readonly kind: 'tree';
    readonly third: 'omitted' | 'true' | 'path' | 'null-or-empty';
    readonly fourth?: boolean;
    readonly fifth?: boolean;
    /** From the receiver's selected declaration, independent of the installed JS entry. */
    readonly declaredOverloads?: InstructionOverloads;
  }
  | {
    readonly kind: 'load';
    readonly plan?: 'none' | 'replace' | 'invoke-lifecycles';
    /** A nonempty bag of literal application data, not its contents. */
    readonly state?: true;
    readonly historyStrategy?: 'push' | 'replace' | 'none';
    /** How the options select a context, independent of destination proof. */
    readonly context?: ImperativeNavigationInput['context'];
  }
  | { readonly kind: 'open'; readonly reason: string; readonly state?: boolean; readonly transition?: boolean };

export interface ImperativeNavigationInput extends ImperativeOwner {
  /** Consulted receiver and explicit context fields on this owner. */
  readonly serviceMembers?: readonly string[];
  readonly source: ImperativeNavigationSource;
  /** One authored instruction token inside source, never the resolved declaration or an options value. */
  readonly selection?: ImperativeNavigationSource;
  readonly text: string;
  readonly kind: 'imperative' | 'guard';
  /** App roots providing this global lifecycle hook, if not every placement. */
  readonly guardRoots?: readonly ProductHandle[];
  /** Immediate context injection requires a context to exist before the owner is constructed. */
  readonly needsHydratedContext?: true;
  /** Declared receiver contract (not a claim that the caller supplies the registered service). */
  readonly contract?: true;
  readonly operation: string;
  readonly callContract?: ImperativeCallContract;
  readonly ownership: 'router' | 'not-ours' | 'gap';
  readonly reason: string | null;
  readonly receiver: ImperativeReceiver['receiver'] | 'guard' | null;
  readonly context: 'root' | 'owner' | 'parent' | 'unknown';
  /** A context operand was supplied, even if it happens to select the receiver's default start. */
  readonly explicitContext?: true;
  /** The target is open, but this call's context operand is understood. Service and placement still need proof. */
  readonly dynamicTargetOnly?: true;
  readonly value: ImperativeNavigationValue;
  /** A closed load option, separate from instruction parameters. An empty bag is still present. */
  readonly queryParams?: Readonly<Record<string, string>>;
  readonly routerManifest: string | null;
  readonly kernelManifest?: string;
}
