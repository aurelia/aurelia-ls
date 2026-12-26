import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

const model = 'export interface Row { label: string } export interface Pending extends Row { code: string; } '
  + 'export interface Reviewed extends Row { tracking: string; }';
const unrelated = 'export interface Receipt { tracking: string }';
const component = `import { Aurelia, StandardConfiguration, bindable, customElement } from '@aurelia/runtime-html';
import type { Row, Pending, Reviewed } from './rows';
import list from './list.html';
import template from './app.html';
@customElement({ name: 'row-list', template: list })
export class RowList { @bindable items: readonly Row[] = []; }
@customElement({ name: 'list-app', template, dependencies: [RowList] })
export class App {
  ready = false;
  pending: readonly Pending[] = [];
  reviewed: readonly Reviewed[] = [];
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const list = '<p repeat.for="item of items">${item.label} ${item.tracking}</p>';
const pending = '<row-list items.bind="pending"></row-list>';
const reviewed = '<row-list items.bind="reviewed"></row-list>';
const both = pending.replace('items.bind', 'if.bind="!ready" items.bind')
  + reviewed.replace('items.bind', 'else items.bind');

function cursor(filePath: string, text: string, name = 'tracking') {
  const offset = text.indexOf(name) + 1;
  expect(offset).toBeGreaterThan(0);
  const lines = text.slice(0, offset).split('\n');
  return { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
}

test('a read missing on one incoming row type still consumes the other declaration', async () => {
  const fixture = routerReviewApp();
  fixture.save('app.ts', component);
  fixture.save('rows.ts', model);
  fixture.save('receipt.ts', unrelated);
  fixture.save('list.html', list);
  fixture.save('app.html', both);
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  try {
    const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const selection = cursor('rows.ts', model);
    const script = { kind: 'template-rename-from-typescript', cursor: selection, retainDormantListeners: true } as const;
    const template = { kind: 'template-rename', cursor: cursor('list.html', list) } as const;
    const start = list.indexOf('tracking');
    const candidate = { candidateReason: 'target-open', source: { path: 'list.html', start, end: start + 'tracking'.length } };
    const refusal = {
      result: 'answered', coverage: 'open',
      value: { status: 'not-available', reason: 'shared-template-targets', candidateRows: [candidate], edits: [] },
    };
    const app = await open();
    for (const newName of [undefined, 'trackingId']) {
      expect(app.ask({ ...script, newName })).toMatchObject(refusal);
      expect(app.ask({ ...template, newName })).toMatchObject({ value: { status: 'not-available', edits: [] } });
    }
    expect(app.ask({ kind: 'template-references', cursor: selection })).toMatchObject({
      result: 'answered', coverage: 'open', value: { candidateRows: [candidate] },
    });
    expect(app.ask({ ...script, cursor: cursor('receipt.ts', unrelated), newName: 'trackingId' }))
      .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
    const complete = (name: string, newName: string) => ({
      value: { status: 'available', edits: ['list.html', 'rows.ts'].map(path => {
        const start = (path === 'list.html' ? list : model).indexOf(name);
        return { oldText: name, newText: newName, source: { path, start, end: start + name.length } };
      }) },
    });
    expect(app.ask({ ...script, cursor: cursor('rows.ts', model, 'label'), newName: 'title' }))
      .toMatchObject(complete('label', 'title'));

    fixture.save('app.html', reviewed);
    const direct = await open();
    for (const query of [script, template]) {
      expect(direct.ask({ ...query, newName: 'trackingId' })).toMatchObject(complete('tracking', 'trackingId'));
    }
    fixture.save('app.html', pending);
    expect((await open()).ask({ ...script, newName: 'trackingId' }))
      .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
    fixture.save('app.html', both);
    expect((await open()).ask(script)).toMatchObject(refusal);
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);

test('a constituent can answer a keyed or scoped read, even ahead of a controller fallback', async () => {
  const fixture = routerReviewApp();
  fixture.save('app.ts', component);
  fixture.save('rows.ts', model);
  fixture.save('app.html', both);
  const keyed = list.replace('item.tracking', "item['tracking']");
  const scoped = list.replace('${item.tracking}', '<span with.bind="item">${tracking}</span>');
  const query = { kind: 'template-rename-from-typescript', cursor: cursor('rows.ts', model), newName: 'trackingId' } as const;
  const refusal = { coverage: 'open', value: { reason: 'shared-template-targets', edits: [] } };
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  try {
    const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    for (const text of [keyed, scoped]) {
      fixture.save('list.html', text);
      expect((await open()).ask(query)).toMatchObject(refusal);
    }
    const controller = component.replace('class RowList {', "class RowList { tracking = 'not yet';");
    fixture.save('app.ts', controller);
    const fallback = await open();
    expect(fallback.ask(query)).toMatchObject(refusal);
    expect(fallback.ask({ ...query, cursor: cursor('app.ts', controller) })).toMatchObject(refusal);
    expect(fallback.ask({ ...query, kind: 'template-rename', cursor: cursor('list.html', scoped) }))
      .toMatchObject({ value: { status: 'not-available', edits: [] } });
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);

test('only the destination which captures a read on another branch is blocked', async () => {
  const fixture = routerReviewApp();
  fixture.save('app.ts', component);
  fixture.save('rows.ts', model);
  fixture.save('app.html', both);
  const script = { kind: 'template-rename-from-typescript', cursor: cursor('rows.ts', model) } as const;
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  try {
    for (const read of ['${item.code}', '<span with.bind="item">${code}</span>']) {
      fixture.save('list.html', list.replace('${item.tracking}', read));
      const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
      expect(app.ask({ ...script, newName: 'trackingId' }))
        .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
      for (const retainDormantListeners of [undefined, true] as const) {
        expect(app.ask({ ...script, newName: 'code', retainDormantListeners }), read)
          .toMatchObject({ value: { reason: 'name-conflict', edits: [] } });
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);
