import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';

async function fixture() {
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'receipt-notification-'));
  const early = path.join(root, 'a.txt'), late = path.join(root, 'z.txt');
  writeFileSync(early, 'a');
  writeFileSync(late, 'z');
  const reads: string[] = [];
  let interrupt: (() => void) | undefined;
  const host = new NodeSemanticRuntimeProjectInputHost({
    fileExists: () => undefined,
    readFile(name) {
      const file = path.resolve(name);
      if (file === early || file === late) reads.push(file);
      if (file === late && interrupt) {
        const run = interrupt;
        interrupt = undefined;
        run();
      }
      return undefined;
    },
  });
  const inputs = new SemanticRuntimeProjectInputAuthority(host);
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projects: [{ rootDir: root, sourceFiles: [] }], projectInputAuthority: inputs,
  });
  const notify = (file: string) => inputs.advance([
    new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file),
  ]);
  const { receipt } = await session.runWithReceipt(ctx => [ctx.readSourceText(early), ctx.readSourceText(late)]);
  return {
    early, late, reads, notify,
    delivery: () => session.isCurrentForDelivery(receipt),
    reuse(onLate?: () => void) {
      reads.length = 0;
      interrupt = onLate;
      return session.run(ctx => ctx.tryAbsorbReceipt(receipt));
    },
    async close() {
      receipt.dispose();
      await session.dispose();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

test('recheck a notified late input first only to disprove an old operation receipt', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.late, 'y');
    f.notify(f.late);
    expect(await f.reuse()).toBe(false);
    expect(f.reads).toEqual([f.late]);

    // Same event, bytes restored. A notification alone is not a cache miss.
    writeFileSync(f.late, 'z');
    expect(await f.reuse()).toBe(true);
    expect(f.reads).toContain(f.early);

    // An equal first observation does not authorize an earlier silent change.
    writeFileSync(f.early, 'b');
    expect(await f.reuse()).toBe(false);
    expect(f.reads).toContain(f.early);
  } finally { await f.close(); }
});

test('the early sample cannot move a relevant reentrant event outside the receipt fence', async () => {
  const f = await fixture();
  try {
    f.notify(f.late);
    expect(await f.reuse(() => f.notify(f.early))).toBe(false); // equal bytes
    expect(await f.reuse(() => f.notify(f.late + '.unrelated'))).toBe(true);
    expect(await f.reuse(() => {
      writeFileSync(f.early, 'b');
      f.notify(f.early);
    })).toBe(false);
  } finally { await f.close(); }
});

test('a silent contradiction identifies a sample, not the result of the next check', async () => {
  const f = await fixture();
  try {
    writeFileSync(f.late, 'y');
    expect(f.delivery()).toBe(false);
    expect(await f.reuse()).toBe(false);
    expect(f.reads).toEqual([f.late]);

    expect(f.delivery()).toBe(false);
    writeFileSync(f.late, 'z');
    expect(await f.reuse(() => f.notify(f.early))).toBe(false);
    expect(await f.reuse()).toBe(true);
    expect(f.reads).toContain(f.early);
  } finally { await f.close(); }
});
