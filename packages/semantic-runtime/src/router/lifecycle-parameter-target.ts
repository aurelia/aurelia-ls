import type { SemanticRouterMigrationSource as Source } from '../api/router-migration.js';
import type { IdentityHandle } from '../kernel/handles.js';

/** The component hook and the actual operand it reads. Neither is evidence the callback will run. */
export interface HookRead {
  readonly hook: 'canLoad' | 'loading';
  readonly channel: 'params' | 'next.params';
  readonly ownerIdentity: IdentityHandle;
  readonly owner: string | null;
  readonly ownership: 'direct' | 'inherited';
  readonly source: Source;
  readonly method: Source;
  readonly keys: readonly string[];
  readonly reason: string | null;
}

export interface HookTarget {
  readonly read: HookRead;
  readonly reads: readonly HookRead[];
  readonly source: Source;
  readonly selection: Source;
  readonly key: string | null;
  readonly partial?: string;
}
