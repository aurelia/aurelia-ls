import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import type { SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import type { SemanticNavigationContext } from '../src/api/navigation-context.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const link = '<a load="items/42?itemId=99&amp;ref=nav">Open</a>';
const page = `import { resolve } from '@aurelia/kernel';
import { IRouteContext, route, RouterConfiguration } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './card.html';
import links from './app.html';

@customElement({ name: 'delivery-card', template })
class Card {
  params = resolve(IRouteContext).getRouteParameters<{ itemId: string }>();
  copy = this.params;
  sample = { itemId: 'other' };
  enabled = true;
  readonly field = 'copy' as const;
  items = [this.sample];
  same: this = { ...this, params: this.sample, copy: this.sample };
  get current() { return this.copy.itemId; }
}
@route({routes:[{id:'item',path:'items/:itemId',component:Card}]})
@customElement({name:'delivery-desk',template:links})
class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration.customize({treatQueryAsParameters:true}))
  .app({host:document.body, component:App}).start();`;

const show = (value: string) => '<span>${' + value + '}</span>';

async function fixture(markup: string, script = page) {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', link + '<au-viewport></au-viewport>');
  app.save('card.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: app.root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  onTestFinished(() => { runtime.retireWorkspaceIncarnation(); app.dispose(); });
  const point = (filePath: string, text: string, token: string, occurrence = 0) => {
    let offset = -1;
    for (let i = 0; i <= occurrence; i++) {
      offset = text.indexOf(token, offset + 1);
      expect(offset, token).toBeGreaterThanOrEqual(0);
    }
    const lines = text.slice(0, offset).split('\n');
    return { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
  };
  const nav = async (cursor: ReturnType<typeof point>, includeIncoming = true) => {
    const answer = await runtime.answerAppQuery({ kind:'navigation-context', cursor, includeIncoming, appRetention:'retain-app' });
    expect(answer.result).toBe('answered');
    return answer.value as SemanticNavigationContext;
  };
  const at = async (name: string, occurrence = 0) => {
    const cursor = point('card.html', markup, name, occurrence);
    const hover = (await runtime.answerAppQuery({
      kind: 'template-cursor-info', cursor, appRetention: 'retain-app',
    })).value as SemanticTemplateCursorInfoResult;
    const brief = await nav(cursor, false);
    expect(hover.navigationContext).toEqual(brief.reader ? brief : undefined);
    const full = await nav(cursor);
    if (full.reader) {
      expect(brief.reader?.incoming).toBeNull();
      const { selection, source } = full;
      expect(selection).toEqual({ filePath: path.join(app.root, 'card.html'),
        start: cursor.offset, end: cursor.offset + name.length });
      expect(markup.slice(source!.start,source!.end)).toBe(full.text);
    }
    return { full, hover };
  };
  return {
    at, nav, point, root: app.root,
    change(text: string) { markup = text; overlay.write(path.join(app.root, 'card.html'), text); },
  };
}

test('the template receiver, not the generic key declaration, identifies the parameter call', async () => {
  const markup = ['📦 ', show('params.itemId'), show('copy?.itemId'), show("params['itemId']"),
    '<a title.to-view="params.itemId">Link</a>', show('params.missing')].join('\r\n');
  const { at, nav, point } = await fixture(markup);
  for (const [token, index] of [['itemId', 0], ['itemId', 1], ["'itemId'", 0], ['itemId', 3]] as const) {
    const {full} = await at(token, index);
    expect(full.reader?.key).toBe('itemId');
    const read = full.reader!.read;
    expect(page.slice(read.method!.start, read.method!.end)).toBe('getRouteParameters');
    expect(full.reader?.incoming).toHaveLength(1);
    expect(full.reader?.incoming?.[0]?.read.results.find(r=>r.key==='itemId')?.values).toMatchObject([
      { origin: 'query', value: '99' },
    ]);
  }
  expect((await at('params')).full.reader?.key).toBeNull();
  const primary = await at('itemId');
  expect(primary.hover.selectedMemberName).toBe('itemId');
  expect(primary.hover.selectedMember?.declarationSource?.start).toBe(page.indexOf('itemId: string'));
  const missing = await at('missing');
  expect(missing.full.reader?.incoming?.[0]?.read.results.find(r=>r.key==='missing')?.values).toEqual([]);
  const forward = await nav(point('app.html',link,'items'));
  expect(forward.rows[0]!.parameters!.reads.find(r=>r.label==='params')?.usedKeys).toContain('missing');
}, 90_000);

test('fallthrough in a repeat and refined contexts preserve the owner, but lookalikes and local slots do not', async () => {
  const expr = show('params.itemId');
  const cases = [
    '<div repeat.for="params of items">' + expr + '</div>',
    '<div with.bind="same">' + expr + '</div>',
    '<div if.bind="enabled">' + expr + '</div>',
    '<div repeat.for="item of items">' + expr + '</div>',
    show('sample.itemId'), show('same.params.itemId'),
  ];
  const { at } = await fixture(cases.join('\n'));
  for (const [index, proved] of [false,false,true,true,false,false].entries()) {
    const {full} = await at('itemId', index);
    expect(!!full.reader, cases[index]).toBe(proved);
  }
  expect((await at('params')).full.reader).toBeUndefined();
}, 90_000);

test('a two-way write to a parameter does not borrow the read-only inspection of a neighboring interpolation', async () => {
  const { at } = await fixture([
    '<input value.bind="params.itemId">',
    '<input value.to-view="params.itemId">',
    show('params.itemId'),
  ].join('\n'));
  const twoWay = await at('itemId');
  expect(twoWay.full.reader).toBeUndefined();
  expect(twoWay.hover.selectedMemberName).toBe('itemId');
  expect((await at('itemId', 1)).full.reader?.key).toBe('itemId');
  expect((await at('itemId', 2)).full.reader?.key).toBe('itemId');
}, 60_000);

test('a replaced field no longer identifies a read, without suppressing peers or surviving undo', async () => {
  const initial = show('copy.itemId') + show('params.itemId');
  const { at, change, nav, point } = await fixture(initial);
  const check = async (before: string, claimed: boolean) => {
    change(before + initial);
    const copy = await at('itemId');
    expect(!!copy.full.reader, before).toBe(claimed);
    expect((await at('itemId',1)).full.reader?.read.label).toBe('params');
    return nav(point('app.ts', page, 'itemId;'));
  };
  await check('', true);
  await check('<let copy.bind="sample"></let>', false);
  for (const prefix of [
    '<i id="other" ref="copy"></i>',
    '<i id="other" ref="$this.copy"></i>',
    `<i id="other" ref="$this['copy']"></i>`,
    '<i id="other" ref="$this[field]"></i>',
    '<let copy.bind="sample" to-binding-context></let>',
  ]) {
    const script = await check(prefix, false);
    expect(script.reader?.reason).toMatch(/replace/);
    expect(script.reader?.incoming).toEqual([]);
  }
  await check('', true);
}, 120_000);
