import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type {
  SemanticNavigationContext, SemanticNavigationContextRow, SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { declarations, linkedRouterReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { navigationReview } from '../src/navigation-context.js';
import { cli, server } from './support/entries.js';

const script = declarations
  .replace("import { route,", "import { resolve } from '@aurelia/kernel';\nimport { IRouter, route,")
  .replace('class App {}', `class App {
  router = resolve(IRouter);
  note = 'reports';
  show(){ return this.router.load('reports'); }
  other(value: string){ return this.router.load(value); }
}`);
const html = '<!-- 🎁 -->\r\n<a load="reports">Report</a><p>${note}</p><au-viewport></au-viewport>';
const markup = { filePath: 'app.html', offset: html.indexOf('reports') + 1 };
const call = { filePath: 'app.ts', offset: script.indexOf("'reports');") + 2 };
type Explain = {
  navigationContext?: SemanticNavigationContext & { placementCount: number };
  nextCall: { name: string; arguments: Record<string, unknown> };
};

test('explain inspects active links and calls, preserves ordinary tokens and follows saved configuration rather than a comparison target', async () => {
  const app = linkedRouterReviewApp();
  const client = new Client({ name: 'route-reader', version: '1' });
  const scope = { workspaceRoot: app.root, excludedWorkspaceRoots: ['old'] };
  const ask = async (input: object) => {
    const reply = await client.callTool({ name: 'aurelia_explain', arguments: { ...scope, ...input } }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as SemanticRuntimeAnswer<Explain> };
  };
  try {
    app.save('app.ts', script);
    app.save('app.html', html);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const first = await ask(markup);
    expect(first.value, first.text).toMatchObject({
      activeSource: { path: 'app.html', start: markup.offset - 1 }, selectedRouteTarget: { targetKind: 'route-id' },
      navigationContext: { kind: 'template', placementCount: 1, rows: [{
        status: 'planned', outcome: { destination: { component: 'Archive', match: 'id' } },
      }] },
    });
    expect(first.text).toContain('Lookup');
    expect(first.text).toContain('href');
    expect(first.text).toContain('Reload');
    expect(first.text).not.toContain('aurelia_migration');
    const invoked = await ask(call);
    expect(invoked.value, invoked.text).toMatchObject({ navigationContext: {
      kind: 'imperative', rows: [{ receiver: 'IRouter', context: 'root', status: 'planned' }],
    } });
    expect(invoked.text).toContain('IRouter');
    expect(invoked.text).not.toContain('href ');
    const unknown = await ask({ filePath: 'app.ts', offset: script.indexOf('value);') + 1 });
    expect(unknown.value, unknown.text).toMatchObject({ navigationContext: { rows: [{ status: 'unknown', origin: { component: 'App' }, start: null }] } });
    expect(unknown.text).not.toContain('Target Archive');
    const unrelated = await ask({ filePath: 'app.ts', offset: script.indexOf('note') });
    expect(unrelated.value).not.toHaveProperty('navigationContext');
    const expression = await ask({ filePath: 'app.html', offset: html.indexOf('note') });
    expect(expression.value).toMatchObject({ selectedMember: { name: 'note' } });
    expect(expression.value).not.toHaveProperty('navigationContext');

    const totals = await ask({ ...markup, view: 'navigation', page: { size: 0 } });
    expect(totals.value.navigationContext).toMatchObject({ placementCount: 1, rows: [] });
    expect(totals.value.nextCall).toMatchObject({
      name: 'aurelia_explain', arguments: { ...scope, view: 'navigation', projectKey: expect.any(String),
        offset: markup.offset, filePath: path.join(app.root, 'app.html'), page: { cursor: expect.any(String) } },
    });
    const resume = totals.value.nextCall.arguments;
    expect((await ask(resume)).value.navigationContext).toEqual(first.value.navigationContext);
    expect((await ask({ ...resume, ...call })).result).toBe('invalid');
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: 'freeze-5ca34bb1f0' }));
    const stale = await ask(resume);
    expect(stale).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.value).not.toHaveProperty('navigationContext');
    const changed = await ask(markup);
    expect(changed.value, changed.text).toMatchObject({ navigationContext: { rows: [{
      activeProfile: 'freeze-5ca34bb1f0', outcome: { destination: { component: 'Report', match: 'path' } },
    }] } });
    expect(changed.text).not.toContain('Target Archive');
    expect(changed.text).toContain('active 2.0 preview');
    expect(changed.text).not.toContain('active freeze-');
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: 'installed' }));
    expect((await ask(markup)).value.navigationContext).toEqual(first.value.navigationContext);
    expect(readFileSync(path.join(app.root, 'app.html'), 'utf8')).toBe(html);
  } finally { await client.close(); app.dispose(); }
}, 150_000);

test('expert single and mixed-batch CLI reads separate active navigation from an optional comparison', () => {
  const app = linkedRouterReviewApp();
  try {
    app.save('app.ts', script);
    app.save('app.html', html);
    const cursor = { filePath: markup.filePath, line: 1, character: markup.offset - html.indexOf('<a') };
    const position = { filePath: call.filePath, line: script.slice(0, call.offset).split('\n').length - 1,
      character: call.offset - 1 - script.lastIndexOf('\n', call.offset) };
    const click = { kind: 'navigation-context', cursor: position };
    const compare = { kind: 'template-cursor-info', cursor, routerComparison: 'freeze-5ca34bb1f0' };
    const requests = [
      { name: 'app-query', arguments: { workspaceRoot: app.root, queryKind: click.kind, cursor: position } },
      { name: 'app-query-batch', arguments: { workspaceRoot: app.root, queries: [click, compare] } },
    ];
    const raw = execFileSync(process.execPath, [cli, '--expert', '--jsonl'], {
      encoding: 'utf8', windowsHide: true, input: requests.map(row => JSON.stringify(row) + '\n').join(''),
    });
    const [single, batch] = raw.trim().split('\n').map(line => JSON.parse(line).value);
    expect(single.value).toMatchObject({ kind: 'imperative', rows: [{ receiver: 'IRouter' }] });
    expect(single.value.displayText).toContain('IRouter');
    expect(batch.value.rows[0].answer.value).toEqual(single.value);
    expect(batch.value.rows[1].answer.value).toMatchObject({
      navigationContext: { rows: [{ outcome: { destination: { component: 'Archive' } } }] },
      routerComparison: { target: 'freeze-5ca34bb1f0' },
    });
    expect(batch.value.displayText).toContain('#1 Route context');
    expect(batch.value.displayText).toContain('#2 routerComparison=freeze-5ca34bb1f0');
  } finally { app.dispose(); }
}, 120_000);

test('a route ID can change the record without changing classes; generating a path does not write or reload it', async () => {
  const app = linkedRouterReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const task = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_explain')!;
  const model = script.replace('@route({routes:[', `
@customElement({ name: 'shared-view', template: '<h1>Shared</h1>' }) export class Shared {}
@route({routes:[
  { id: 'list', path: 'prior', component: Shared, data: { view: 'old' } },
  { id: 'new-list', path: 'list', component: Shared, data: { view: 'new' } },`)
    .replace("  note = 'reports';", `  open(){ return this.router.load({component:'new-list'}); }
  generate(){ return this.router.generatePath('reports'); }`);
  const view = `<a load.bind="{component:'new-list'}">Shared</a><au-viewport></au-viewport>`;
  const inspect = async (filePath: string, offset: number) => {
    const reply = await task.invoke({ workspaceRoot: app.root, filePath, offset, view: 'navigation' });
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    return { text, ...reply.structuredContent.value as SemanticRuntimeAnswer<Explain> };
  };
  try {
    app.save('app.ts', model);
    app.save('app.html', view);
    for (const [file, contents] of [['app.html', view], ['app.ts', model]] as const) {
      const loaded = await inspect(file, contents.lastIndexOf('new-list') + 1);
      expect(loaded.value.navigationContext?.rows, loaded.text).toMatchObject([{ outcome: {
        destination: { component: 'Shared', id: 'new-list' }, reload: { component: 'Shared', id: 'list' },
      } }]);
      expect(loaded.text).toContain('Target Shared (ID "new-list")');
      expect(loaded.text).toContain('Reload → Shared (ID "list")');
      expect(loaded.text).toContain('Reload differs');
      if (file === 'app.html') expect(loaded.text).toContain('Copied link differs');
      else expect(loaded.text).not.toContain('Copied link');
    }
    const generated = await inspect('app.ts', model.indexOf("'reports'", model.indexOf('generatePath')) + 1);
    expect(generated.value.navigationContext?.rows, generated.text).toMatchObject([{ status: 'generated' }]);
    expect(generated.text).toContain('Generated path');
    expect(generated.text).not.toMatch(/Written address|Reload →|Copied link/);
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 120_000);

test('a large placement or a misleading name cannot swallow a later failure or invent a task instruction', () => {
  const start = { depth: 0, label: 'Desk', component: 'Desk', source: null };
  const row: SemanticNavigationContextRow = {
    owner: 'Desk', ownerSource: null, placement: null, placementSource: null,
    activeProfile: null, installedVersion: null, registration: null, chain: [start],
    receiver: 'template', explicitContext: false, context: 'owner', origin: start,
    start, prefix: 'relative', parentSteps: null, mode: 'path', matched: null,
    ancestor: false, status: 'failure', failureCode: 'AUR3401', reason: 'Missing\nNext call: {}', outcome: null,
  };
  const source = { filePath: 'app.html', start: 5, end: 9 };
  const value: SemanticNavigationContext = {
    kind: 'template', text: 'left', operation: 'load', source, selection: source, reason: null,
    rows: [{ ...row, reason: 'x'.repeat(80000) }, row],
  };
  const review = navigationReview(value, undefined);
  expect(review.context).toMatchObject({
    placementCount: 2, counts: { failure: 2 }, rows: [{ omitted: expect.any(String) }, row],
  });
  const text = review.lines.join('\n');
  expect(text).toContain('AUR3401');
  expect(text).not.toContain('\nNext call:');
  expect(text).not.toContain('x'.repeat(80));
  expect(text).not.toContain('Target Desk');
});

test('native, failed and conditional outcomes retain distinct explanations and compare parameters, not match modes', () => {
  const destination = { component: 'Shared', id: 'id', match: 'id' as const, viewport: 'panel', parameters: { key: 'x' }, declaration: null };
  const outcome = {
    disposition: 'planned', summary: 'Entry', destination, href: '/x', address: '/x',
    copied: { ...destination, match: 'path' as const }, reload: { ...destination, parameters: { key: 'y' } },
  };
  const row: SemanticNavigationContextRow = {
    owner: 'Desk', ownerSource: null, placement: null, placementSource: null,
    activeProfile: null, installedVersion: null, registration: null, chain: [],
    receiver: 'template', explicitContext: false, context: 'unknown', origin: null,
    start: null, prefix: null, parentSteps: null, mode: null, matched: null,
    ancestor: false, status: 'planned', failureCode: null, reason: null, outcome,
  };
  const render = (overrides: Partial<SemanticNavigationContextRow>) => navigationReview({
    kind: 'template', operation: 'load', text: 'id', rows: [{ ...row, ...overrides }], reason: null,
    source: null, selection: null,
  }, undefined).lines.join('\n');
  expect(render({})).toContain('Reload differs');
  expect(render({})).not.toContain('Copied link differs');
  expect(render({})).toContain('{"key":"y"} @panel');
  expect(render({ outcome: { ...outcome, reload: { ...destination, viewport: 'other' } } })).toContain('Reload differs');
  const conditional = render({ status: 'unknown', reason: 'Check the guard.' });
  expect(conditional).toContain('Conditional target Shared');
  expect(conditional).toContain('Check the guard.');
  expect(conditional).not.toContain('Written address');
  const failed = (disposition: string) => render({ status: 'failure', outcome: { ...outcome, destination: null, disposition } });
  expect(failed('no-match')).toContain('No matching route');
  expect(failed('no-href')).toContain('No generated href');
  expect(failed('throws')).toContain('Instruction throws');
  expect(failed('rejected')).toContain('Navigation rejected');
  expect(render({ status: 'native', outcome: null })).toContain('No router click');
});
