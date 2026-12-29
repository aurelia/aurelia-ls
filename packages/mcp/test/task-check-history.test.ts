import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import type { FindingChange } from '../src/tasks/finding-changes.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

test('a saved comparison uses its complete file projection and exact companion without lending a raw cursor', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const task = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_check')!;
  const workspace = { workspaceRoot: app.root };
  const report = async (filePath: string, args: object = {}) => {
    const reply = await task.invoke({ ...workspace, filePath, ...args });
    return reply.structuredContent.value as SemanticRuntimeAnswer<{
      baselineId?: string; rows?: readonly unknown[]; nextCall?: { arguments: object };
    }>;
  };
  const current = async () => sessions.overview(workspace, { cachedAppLimit: 2 },
    value => value.sessions[0]!.analysisCache!.value.cachedApps[0]);
  const html = '<i>${parcel.code}</i><desk-peer></desk-peer>';
  const owner = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import desk from './layout.html';
import { Peer } from './peer';
@customElement({ name: 'desk', template: desk, dependencies: [Peer] })
export class Desk { parcel = { code: 2 }; }
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:Desk }).start();`;
  app.save('app.html', '');
  app.save('app.ts', owner);
  app.save('layout.html', html);
  app.save('other.html', '<p>${state}</p>');
  app.save('peer.ts', "import { customElement } from '@aurelia/runtime-html'; import template from './other.html'; "
    + "@customElement({ name:'desk-peer', template }) export class Peer { state = 0; }");
  try {
    const { baselineId: since } = (await report('layout.html', { view: 'baseline' })).value;
    expect(since).toBeTypeOf('string');
    expect(await current()).toMatchObject({ runtimeTemplateFileCount: 1 });
    // The script's owner comes from its actual import, not from its basename.
    expect((await report('app.ts')).value.rows).toEqual([]);
    expect(await current()).toMatchObject({ runtimeTemplateFileCount: 1 });
    const broken = html.replace('code', 'lost');
    app.save('layout.html', broken);
    const delta = await report('layout.html', { since, page: { size: 1 } });
    expect(delta).toMatchObject({ value: { comparison: 'reported', totals: { added: 2 } } });
    expect(await current()).toMatchObject({ runtimeTemplateFileCount: 1 });
    const more = delta.value.nextCall!.arguments;
    expect(await report('layout.html', more)).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
    app.save('layout.html', ' ' + broken);
    expect(await report('layout.html', more)).toMatchObject({ result: 'invalid' });
    app.save('layout.html', html);
    expect(await report('layout.html', { since })).toMatchObject({ value: { comparison: 'reported', totals: { added: 0 } } });
    app.save('app.ts', owner.replace('parcel =', 'parcel: { code: string } ='));
    expect(await report('app.ts')).toMatchObject({ value: { rows: expect.arrayContaining([
      expect.objectContaining({ diagnosticKind: 'TS2322' }),
    ]) } });
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 90_000);

test('check finds an off-page member regression and distinguishes detachment from repair', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const task = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_check')!;
  const filePath = 'app.html';
  const check = async (args: object = {}) => {
    const reply = await task.invoke({ workspaceRoot: app.root, filePath, ...args });
    const answer = reply.structuredContent.value as SemanticRuntimeAnswer<Record<string, unknown>>;
    expect(answer.result).toBe('answered');
    return answer.value;
  };
  try {
    const owner = declarations.replace('class App {}', "class App { parcel = { trackingCode: 'R01' }; }");
    const bays = Array.from({ length: 12 }, (_, i) => '<li>${bay' + i + 'Eta}</li>');
    const original = '<ul>' + bays.join('\n') + '</ul>\n<p>📦 ${parcel.trackingCode}</p>';
    const broken = original.replace('trackingCode', 'trackingNode');
    app.save('app.ts', owner);
    app.save(filePath, original);
    app.save('archive.html', original);
    const page = { size: 2 };
    const first = await check({ page });
    const before = await check({ view: 'baseline' });
    expect(first.rows).toHaveLength(page.size);
    expect(first.nextCall).toMatchObject({ name: 'aurelia_check' });
    expect(before.count).toBeGreaterThanOrEqual(bays.length);
    expect(before.baselineId).toBeTypeOf('string');

    app.save(filePath, broken);
    expect((await check({ page })).rows).toEqual(first.rows);
    const delta = await check({ since: before.baselineId });
    const start = broken.indexOf('trackingNode');
    const source = { path: filePath, start, end: start + 'trackingNode'.length };
    const added = { kind: 'added', finding: { source } };
    expect(delta).toMatchObject({
      comparison: 'reported', totals: { added: 2, absent: 0, relocated: 0, unchanged: before.count },
      rows: [added, added],
    });
    expect((delta.rows as FindingChange[]).map(row => row.finding.diagnosticKind).sort()).toEqual([
      'missing-expression-member', 'template-expression-typescript-diagnostic',
    ]);
    const { baselineId: since } = await check({ view: 'baseline' });
    expect(since).toBeTypeOf('string');

    // Only the import changes. The selected file still contains the bad read.
    app.save('app.ts', owner.replace('./app.html', './archive.html'));
    const empty = await task.invoke({ workspaceRoot: app.root, filePath });
    const text = empty.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');
    expect(text).toContain('Saved');
    expect(text).not.toContain('row coverage: complete');
    expect(text).toMatch(/Template checking not established.*Returned 0/);
    const detached = await check({ since });
    expect(detached).toMatchObject({
      comparison: 'unavailable', templateScope: { request: 'template-file', representation: 'unrepresented' },
    });
    expect(detached).not.toHaveProperty('totals');
    app.save('app.ts', owner);
    expect((await check({ since: before.baselineId })).rows).toEqual(delta.rows);
    app.save(filePath, original);
    expect(await check({ since })).toMatchObject({
      comparison: 'reported', totals: { added: 0, absent: 2, relocated: 0, unchanged: before.count },
    });
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);
