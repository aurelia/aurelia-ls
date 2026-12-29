import { AsyncLocalStorage } from 'node:async_hooks';
import { isProxy } from 'node:util/types';

import type { KernelStore } from '../kernel/store.js';
import type { SemanticRuntimeAppQueryRequest } from './contracts.js';
import type { ManagedSemanticWorkspaceSession } from './managed-workspace-session.js';
import type { PreparedResourceInventory, ResourceInventoryIssuer } from './resource-discovery.js';

const scopes = new AsyncLocalStorage<ManagedSemanticWorkspaceOperationScope>();
export const prepareEditorCursor = Symbol('prepare-editor-cursor');

const editorCursorFields = new Set([
  'kind', 'sourceFilePath', 'cursor', 'analysisDepth', 'templateAnalysisBreadth', 'diagnosticProjection',
  'includeAuthoringTemplates', 'inquiryProfile', 'appRetention', 'detail', 'applicationEntrypointPolicy',
]);
// Only the editor's one unbounded read, never a continuation or a caller budget.
const completionFields = new Set(['kind', 'sourceFilePath', 'cursor', 'inquiryProfile', 'appRetention', 'page', 'pagePolicy']);
const completionPage = new Set(['cursor']);
const completionPolicy = new Set(['templateCompletions']);
// A named task cursor has no secondary source, graph override, page or disposal policy.
// Keep the positional query separate from its optional transport budget.
const taskCursorFields = new Set(['savedDocument', 'kind', 'projectKey', 'cursor', 'inquiryProfile', 'appRetention', 'pagePolicy']);
const taskCheckFields = new Set(['savedDocument', 'kind', 'projectKey', 'sourceFile', 'page', 'inquiryProfile', 'appRetention', 'pagePolicy']);
const sourceFields = new Set(['filePath']);
const pageFields = new Set(['size', 'cursor']);
const pagePolicyFields = new Set(['maxSize', 'maxRowsJsonBytes']);
const positionFields = new Set(['filePath', 'line', 'character', 'offset']);

// Neither proposal nor ordinary fallback may re-read a getter, consult a
// second source selector or inherit an unrelated disposal policy.
function plainFields(value: object, allowed: ReadonlySet<string>, request = false): boolean {
  if (isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Reflect.ownKeys(value).every(key => {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable === true && 'value' in field
      && (request && (key === 'cursor' || key === 'pagePolicy' || key === 'sourceFile' || key === 'page')
        || field.value == null || ['string', 'number', 'boolean'].includes(typeof field.value));
  });
}

/** Reentrancy and scratch lifetime for one managed callback, including its pending runtime calls. */
export class ManagedSemanticWorkspaceOperationScope {
  readonly parent = ManagedSemanticWorkspaceOperationScope.current();
  active = true;
  resourceInventory?: WeakMap<ResourceInventoryIssuer, PreparedResourceInventory>;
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

  /** One immediate editor projection. Never assimilate a promise or keep a reader open across turns. */
  runImmediate<TResult>(callback: () => TResult): TResult {
    return scopes.run(this, callback);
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

  takeFirstDocumentRead(request: SemanticRuntimeAppQueryRequest): SemanticRuntimeAppQueryRequest | null {
    const first = this.enteringRequest === request;
    this.enteringRequest = undefined;
    if (!first || isProxy(request)) return null;
    // Inspect descriptors before reading a selector. The cursor on a page
    // is a scalar, not another position or a second choice of source.
    if (Object.getOwnPropertyDescriptor(request, 'kind')?.value === 'template-completions') {
      if (!plainFields(request, completionFields, true) || request.inquiryProfile !== 'lsp-cursor'
        || request.cursor == null || !plainFields(request.cursor, positionFields)
        || request.page == null || !plainFields(request.page, completionPage) || request.page.cursor != null
        || request.pagePolicy == null || !plainFields(request.pagePolicy, completionPolicy)
        || request.pagePolicy.templateCompletions !== 'all') return null;
      return { ...request, cursor: { ...request.cursor }, page: { ...request.page }, pagePolicy: { ...request.pagePolicy } };
    }
    const check = Object.hasOwn(request, 'sourceFile');
    const allowed = check ? taskCheckFields : Object.hasOwn(request, 'projectKey') ? taskCursorFields : editorCursorFields;
    if (!plainFields(request, allowed, true)
      || request.pagePolicy != null && !plainFields(request.pagePolicy, pagePolicyFields)) return null;
    const policy = request.pagePolicy == null ? {} : { pagePolicy: { ...request.pagePolicy } };
    if (check) {
      if (request.inquiryProfile !== 'mcp-orientation' || request.projectKey == null
        || request.kind !== 'app-diagnostics' && request.kind !== 'app-diagnostic-summary'
        || request.sourceFile == null || !plainFields(request.sourceFile, sourceFields)
        || request.page != null && !plainFields(request.page, pageFields)) return null;
      return {
        ...request, ...policy, sourceFile: { ...request.sourceFile },
        ...(request.page == null ? {} : { page: { ...request.page } }),
      };
    }
    if (request.kind !== 'template-cursor-info' || request.cursor == null || !plainFields(request.cursor, positionFields)) return null;
    return { ...request, ...policy, cursor: { ...request.cursor } };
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
