import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const claim = { projectKey: 'parcel', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;

const script = `import { resolve } from '@aurelia/kernel';
import { IRouter, IContextRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  readonly router = resolve(IRouter);
  plain() { return this.router.load('/archive', { queryParams: { ref: 'desk' } }); }
  inline() { return this.router.load('/archive?ref=desk'); }
  joined() { return this.router.load('reports??k=1#notes', { queryParams: { k: '2' } }); }
  literal() { return this.router.load('reports??k=1#notes'); }
  ordered() { return this.router.load('reports', { queryParams: { z: 'a+b #&?', '10': 'ten', '2': 'two', note: '🚲', flag: '' } }); }
  dot() { return this.router.load('reports/.?k=1', { queryParams: { k: '2' } }); }
  up() { return this.router.load('reports/..#more', { queryParams: { k: '2' } }); }
  queryDots() { return this.router.load('reports?trail=/../steps#notes', { queryParams: { k: '2' } }); }
  empty() { return this.router.load('reports', { queryParams: {} }); }
  item() { return this.router.load('items/42?id=old', { context: null, queryParams: { id: 'other' } }); }
  page() { return this.router.load('?q=1', { queryParams: { ref: 'desk' } }); }
  object() { return this.router.load({ component: 'reports' }, { queryParams: { ref: 'desk' } }); }
  array() { return this.router.load(['reports'], { queryParams: { ref: 'desk' } }); }
  param() { return this.router.load('item(id=42)', { queryParams: { ref: 'desk' } }); }
  variable(ref: string) { return this.router.load('reports', { queryParams: { ref } }); }
  bag() { const o = { queryParams: { ref: 'desk' } }; return this.router.load('reports', o); }
  duplicate() { return this.router.load('reports', { queryParams: { key: 'one', key: 'two' } }); }
  unknownPath(path: string) { return this.router.load(path, { queryParams: { ref: 'desk' } }); }
  mutable() { const q = { ref: 'desk' }; q.ref = 'new'; return this.router.load('reports', { queryParams: q }); }
  unknown(options: object) { return this.router.load('reports', { queryParams: { ref: 'desk' }, ...options }); }
  computed(key: string) { return this.router.load('reports', { queryParams: { [key]: 'desk' } }); }
  hidden() { return this.router.load('reports', { queryParams: { get ref() { throw new Error('not executed'); } } }); }
  prototype() { return this.router.load('reports', { queryParams: { '__proto__': 'desk' } }); }
  nested() { return this.router.load('reports', { queryParams: { ...{ ref: 'desk' } } }); }
  fragment() { return this.router.load('reports', { queryParams: { ref: 'desk' }, fragment: 'notes' }); }
  none() { return this.router.load('reports', { historyStrategy: 'none', queryParams: { ref: 'desk' } }); }
  supplied(router: IRouter) { return router.load('reports', { queryParams: { ref: 'desk' } }); }
  construct() { return this.router.createViewportInstructions('reports', { queryParams: { ref: 'desk' } }); }
  fake() { return { load(p: string, o: object) {} }.load('reports', { queryParams: { ref: 'desk' } }); }
}`).replace('class Item {}', `class Item {
  readonly localRouter = resolve(IContextRouter);
  parent() { return this.localRouter.load('../archive', { queryParams: { ref: 'desk' } }); }
  explicit() { return this.localRouter.load('archive', { queryParams: { ref: 'desk' }, context: null }); }
}`);

test('scalar query options follow the selected load and URL, never a replacement or a route parameter', async () => {
  const app = routerReviewApp('installed');
  app.save('app.ts', script);
  const overlay = new MutableProjectSourceOverlay();
  const file = path.join(app.root, 'app.ts');
  const runtime = await createSemanticRuntime({
    workspaceRoot: app.root, projects: [{ projectKey: claim.projectKey, rootDir: app.root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const point = (name: string, text = script) => {
    const start = text.indexOf('  ' + name + '(');
    const offset = text.indexOf('(', text.indexOf('this.', start)) + 1;
    return { filePath: file, offset };
  };
  try {
    const { rows, revision } = runtime.routerMigration({ ...claim, kind: 'imperative', page: { size: 100 } }).value;
    const site = (name: string) => {
      const start = script.indexOf('  ' + name + '(');
      const end = script.indexOf('\n', start);
      const found = rows.filter(r => r.source.start > start && r.source.end <= end);
      expect(found, name).toHaveLength(1);
      return found[0]!;
    };
    const plain = site('plain');
    expect(plain).toMatchObject({
      status: 'unchanged', text: "'/archive'", before: { address: '/archive?ref=desk', href: null },
    });
    expect(script.slice(plain.source.start, plain.source.end)).toBe(plain.text);
    for (const key of ['before', 'after', 'legacy'] as const) {
      expect(plain[key]).toEqual(site('inline')[key]);
      expect(site('item')[key]).toMatchObject({
        address: '/items/42?id=old&id=other', destination: { parameters: { id: '42' } },
      });
      for (const name of ['parent', 'explicit']) expect(site(name)[key]?.address, name).toBe('/archive?ref=desk');
    }
    const query = '?2=two&10=ten&z=a%2Bb+%23%26%3F&note=%F0%9F%9A%B2&flag=';
    expect(site('ordered')).toMatchObject({
      status: 'changed', alternatives: [],
      before: { address: '/archive' + query, destination: { component: 'Archive' } },
      after: { address: '/reports' + query, destination: { component: 'Report' },
        saved: { component: 'Archive' }, reload: { component: 'Report' } },
      legacy: { address: '/reports' + query, reload: { component: 'Archive' } },
    });
    expect(site('empty')).toMatchObject({ status: 'changed', alternatives: [], before: { address: '/archive' } });
    expect(site('joined').before?.address).toBe('/archive?k=1&k=2#notes');
    expect(site('joined').after?.address).toBe('/reports?k=1&k=2#notes');
    expect(site('literal').after?.address).toBe('/reports?k=1#notes');
    expect(site('queryDots').after?.address).toBe('/reports?trail=%2F..%2Fsteps&k=2#notes');
    const oldPin = runtime.routerMigration({ ...claim, target: 'redesign-2595', source: point('plain') }).value;
    expect(oldPin.rows[0]!.after).toEqual(plain.after);
    expect(oldPin.revision).not.toBe(revision);
    expect(site('fake').status).toBe('not-ours');
    for (const name of ['variable', 'mutable', 'computed', 'unknown', 'hidden', 'prototype', 'nested', 'supplied',
      'object', 'array', 'param', 'page', 'fragment', 'none', 'construct', 'dot', 'up', 'bag', 'duplicate', 'unknownPath']) {
      const row = site(name);
      expect(row.status, name).toBe('unknown');
      expect(row.alternatives).toEqual([]);
      expect(row.after?.address ?? null).toBeNull();
    }
    expect(site('variable').reason).toContain('queryParams');
    for (const name of ['ordered', 'empty']) {
      expect(runtime.routerMigrationEdit({ ...claim, siteId: site(name).siteId, revision }).value).toMatchObject({
        status: 'refused', edit: null, proposalId: null, reason: expect.stringContaining('queryParams'),
      });
    }
    const offset = script.indexOf("'desk'", plain.source.end);
    expect(offset).toBeGreaterThan(plain.source.end);
    overlay.write(file, script.slice(0, offset) + "'ship'" + script.slice(offset + "'desk'".length));
    expect(runtime.routerMigration({ ...claim, rowId: plain.id }).result).toBe('invalid');
    const changed = runtime.routerMigration({ ...claim, source: point('plain') }).value.rows[0]!;
    expect(changed.source).toEqual(plain.source);
    expect(changed.after?.address).toBe('/archive?ref=ship');
    for (const [option, name] of [['useUrlFragmentHash', 'joined'], ['treatQueryAsParameters', 'plain']] as const) {
      const text = script.replace(',RouterConfiguration)', ',RouterConfiguration.customize({' + option + ':true}))');
      overlay.write(file, text);
      const inspect = (method: string) => runtime.routerMigration({ ...claim, source: point(method, text) }).value.rows[0]!;
      expect(inspect(name).status).toBe('unknown');
      if (option === 'useUrlFragmentHash') expect(inspect('plain').after?.address).toBe('/#/archive?ref=desk');
      else expect(inspect('inline')).toMatchObject({ status: 'unknown', reason: expect.stringContaining('treatQueryAsParameters') });
    }
    overlay.write(file, script);
    expect(runtime.routerMigration({ ...claim, rowId: plain.id }).value.rows).toEqual([plain]);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('a different active router cannot inherit the RC.2 query proof from its installed manifest', async () => {
  const app = routerReviewApp('installed');
  app.save('app.ts', script);
  app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: 'master-af62886741' }));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey: claim.projectKey }] });
  try {
    const source = { filePath: path.join(app.root, 'app.ts'), offset: script.indexOf("'/archive'", script.indexOf('  plain(')) };
    const [row] = runtime.routerMigration({ ...claim, source }).value.rows;
    expect(row).toMatchObject({
      installedVersion: '2.0.0-rc.2', activeProfile: 'master-af62886741', status: 'unknown', alternatives: [],
    });
    expect(row?.after?.address ?? null).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('editor recovery on one options object cannot close it or invalidate neighboring calls', async () => {
  const app = routerReviewApp('installed');
  app.save('app.ts', "import { resolve } from '@aurelia/kernel';\nimport { IRouter } from '@aurelia/router';\n"
    + declarations.replace('class App {}', `class App {
      readonly router = resolve(IRouter);
      first() { return this.router.load('reports', { queryParams: { ref: 'desk' } }); }
      typing() { return this.router.load('reports', { queryParams: { ref: 'desk
      } }); }
      missingComma() { return this.router.load('reports', { queryParams: { ref: 'desk' x: 'two' } }); }
      last() { return this.router.load('reports', { queryParams: { ref: 'desk', x: 'two' } }); }
    }`));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey: claim.projectKey }] });
  try {
    const { rows } = runtime.routerMigration({ ...claim, kind: 'imperative' }).value;
    expect(rows.map(row => row.status)).toEqual(['changed', 'unknown', 'unknown', 'changed']);
    expect(rows.map(row => row.after?.address ?? null)).toEqual(['/reports?ref=desk', null, null, '/reports?ref=desk&x=two']);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
