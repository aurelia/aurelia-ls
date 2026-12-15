import { AsyncLocalStorage } from 'node:async_hooks';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { KernelStore } from '../kernel/store.js';
import type { ManagedSemanticWorkspaceSession } from './managed-workspace-session.js';
import type { PreparedResourceInventory } from './resource-discovery.js';

const scopes = new AsyncLocalStorage<ManagedSemanticWorkspaceOperationScope>();

/** Reentrancy and scratch lifetime for one managed callback, including its pending runtime calls. */
export class ManagedSemanticWorkspaceOperationScope {
  readonly parent = ManagedSemanticWorkspaceOperationScope.current();
  active = true;
  resourceInventory?: WeakMap<AureliaAppWorldProjectEmission, PreparedResourceInventory>;

  constructor(
    readonly session: ManagedSemanticWorkspaceSession,
    private store?: KernelStore,
  ) {}

  static current(): ManagedSemanticWorkspaceOperationScope | null {
    return scopes.getStore() ?? null;
  }

  static forStore(store: KernelStore): ManagedSemanticWorkspaceOperationScope | null {
    const scope = scopes.getStore();
    return scope?.active && scope.store === store ? scope : null;
  }

  run<TResult>(callback: () => TResult): TResult {
    return scopes.run(this, callback);
  }

  close(): void {
    // Child async resources can still see this scope after the callback returns.
    this.active = false;
    this.store = undefined;
    this.resourceInventory = undefined;
  }
}
