import path from 'node:path';
import { expect, test } from 'vitest';

import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.ts');
const code = `import { customElement } from '@aurelia/runtime-html';
import { resolve } from '@aurelia/kernel';
import { IObservation as Observe } from '@aurelia/runtime';
import template from './app.html';

class Set { size = 2; }
@customElement({ name: 'app-root', template })
export class App {
  message = 'hello';
  orders = [1, 2];
  prices = new Map<string, number>();
  selected = new globalThis.Set<string>();
  arrayLike = {length: 2};
  fake = new Set();
  readonly service = resolve(Observe);
  start(typed: Observe) {
    const obs = resolve(Observe);
    const cb = () => {};
    this.service.watch(this, 'orders.length', cb);
    resolve(Observe).watch(this, o => o.orders.length, cb);
    obs.watch(this, 'prices.size', cb);
    obs.watch(this, o => o.prices.size, cb);
    obs.watch(this, 'selected.size', cb);
    obs.watch(this, o => o.selected.size, cb);
    obs.watch(this, o => o.orders['length'], cb);
    obs.watch(this, 'ord\\x65rs.length', cb);
    obs.watch(this, o => o.orders.length + o.selected.size, cb);
    obs.watch(this, 'message.length', cb);
    obs.watch(this, o => o.arrayLike.length, cb);
    obs.watch(this, o => o.fake.size, cb);
    obs.watch(this, () => this.orders.length, cb);
    obs.watch(this, o => o.orders.map(n => n * 2).length, cb);
    obs.watch(this, 'orders.slice(1).length', cb);
    obs.watch(this.orders.slice(1), o => o.length, cb);
    obs.watch(this, o => (o.arrayLike as unknown as number[]).length, cb);
    typed.watch(this, 'prices.size', cb);
    const other = { watch(...args: unknown[]) {} };
    other.watch(this, 'orders.length', cb);
    let mutable = resolve(Observe);
    mutable = typed;
    mutable.watch(this, 'selected.size', cb);
  }
}`;

test('watch count review follows admitted service reads and collection owners, not spellings or a presumed last listener', async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, code);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const proposed = runtime.frameworkReport({ projectKey, compareTo }).value.proposed!;
      const sites = proposed.observations.filter(row => row.rule === 'collection-count-resubscribe' && row.filePath === file);
      const closed = sites.filter(row => row.state === 'known');
      expect(closed.map(row => code.slice(row.start, row.end))).toEqual([
        'orders.length', 'o.orders.length', 'prices.size', 'o.prices.size', 'selected.size', 'o.selected.size',
        "o.orders['length']", 'ord\\x65rs.length', 'o.orders.length', 'o.selected.size',
      ]);
      expect(new Set(closed.map(row => row.start)).size).toBe(closed.length);
      expect(closed.every(row => row.value === (compareTo === '2.0.0-rc.2' ? 'enabled' : 'disabled'))).toBe(true);
      expect(closed.every(row => row.message.includes('last subscriber'))).toBe(true);
      expect(closed.every(row => row.message.includes('can miss') === (compareTo === '2.0.0-rc.2'))).toBe(true);
      expect(sites.filter(row => row.state === 'unknown')).toMatchObject([
        { start: code.lastIndexOf('selected.size'), message: expect.stringContaining('mutable') },
      ]);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
