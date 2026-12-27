import { AsyncLocalStorage } from 'node:async_hooks';
import { isProxy } from 'node:util/types';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { KernelStore } from '../kernel/store.js';
import type { SemanticRuntimeAppQueryRequest } from './contracts.js';
import type { ManagedSemanticWorkspaceSession } from './managed-workspace-session.js';
import type { PreparedResourceInventory } from './resource-discovery.js';

const scopes = new AsyncLocalStorage<ManagedSemanticWorkspaceOperationScope>();

const cursorFields = new Set([
  'kind', 'sourceFilePath', 'cursor', 'analysisDepth', 'templateAnalysisBreadth', 'diagnosticProjection',
  'includeAuthoringTemplates', 'inquiryProfile', 'appRetention', 'detail', 'applicationEntrypointPolicy',
]);
const positionFields = new Set(['filePath', 'line', 'character', 'offset']);

// Neither proposal nor ordinary fallback may re-read a getter, consult a
// second source selector or inherit an unrelated disposal policy.
function plainFields(value: object, allowed: ReadonlySet<string>): boolean {
  if (isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Reflect.ownKeys(value).every(key => {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable === true && 'value' in field
      && (key === 'cursor' || field.value == null || ['string', 'number', 'boolean'].includes(typeof field.value));
  });
}

/** Reentrancy and scratch lifetime for one managed callback, including its pending runtime calls. */
export class ManagedSemanticWorkspaceOperationScope {
  readonly parent = ManagedSemanticWorkspaceOperationScope.current();
  active = true;
  resourceInventory?: WeakMap<AureliaAppWorldProjectEmission, PreparedResourceInventory>;
  private firstRead = true;
  private enteringRequest?: unknown;

  constructor(
    readonly session: ManagedSemanticWorkspaceSession,
    private store?: KernelStore,
    private recheck?: () => void,
  ) {}

  static current(): ManagedSemanticWorkspaceOperationScope | null {
    return scopes.getStore() ?? null;
  }

  static forStore(store: KernelStore): ManagedSemanticWorkspaceOperationScope | null {
    const scope = scopes.getStore();
    return scope?.active && scope.store === store ? scope : null;
  }

  run<TResult>(callback: () => TResult | PromiseLike<TResult>): Promise<TResult> {
    // A lazy PromiseLike starts its work in then(), not necessarily in the
    // callback. Assimilate it here so it can't wait on its own reader/writer.
    return scopes.run(this, () => Promise.resolve(callback()));
  }

  /** One synchronous entry through the managed facade, never an ambient
   * allowance for a direct, nested or later call in the same async context. */
  invokeRead<T>(request: unknown, invoke: () => T): T {
    if (!this.firstRead) return invoke();
    this.firstRead = false;
    if (ManagedSemanticWorkspaceOperationScope.current() !== this) return invoke();
    this.enteringRequest = request;
    try { return invoke(); } finally { this.enteringRequest = undefined; }
  }

  takeFirstCursor(request: SemanticRuntimeAppQueryRequest): SemanticRuntimeAppQueryRequest | null {
    const first = this.enteringRequest === request;
    this.enteringRequest = undefined;
    if (!first || !plainFields(request, cursorFields) || request.kind !== 'template-cursor-info'
      || request.cursor == null || !plainFields(request.cursor, positionFields)) return null;
    return { ...request, cursor: { ...request.cursor } };
  }

  composedEarlierAnswer(): void {
    this.firstRead = false;
    this.enteringRequest = undefined;
  }

  requireCurrentForReacquisition(): void {
    if (!this.recheck) throw new Error('Cannot reacquire outside a managed read.');
    this.recheck();
  }

  close(): void {
    // Child async resources can still see this scope after the callback returns.
    this.active = false;
    this.store = undefined;
    this.recheck = undefined;
    this.resourceInventory = undefined;
  }
}
