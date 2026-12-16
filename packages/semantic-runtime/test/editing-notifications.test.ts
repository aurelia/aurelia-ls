import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { routerReviewApp } from './support/router-review-app.js';

const header = `import { Aurelia, StandardConfiguration, customElement, watch, watch as track } from '@aurelia/runtime-html';
import { observable, observable as notify } from '@aurelia/runtime';
import template from './app.html';`;
const element = "@customElement({name:'ticket-queue', template})";
const bootstrap = 'new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();';
const component = (members: string, prefix = '', base = '') =>
  `${header}\n${prefix}\n${element} export class App ${base} { ${members} }\n${bootstrap}`;
const markup = '<input value.bind="filter"><input value.bind="station">';
const code = component(`@observable filter = ''; station = 'West';
  filterChanged(value: string) { this.term = value; }
  private term = '';
  @watch('station') assignDesk(label: string) { this.term = label; }
  reset() { this.filterChanged(''); }`);
const script = 'template-rename-from-typescript';
const template = 'template-rename';

async function setup(source: string, html = markup, tools?: string, js = false) {
  const app = routerReviewApp();
  app.save('app.ts', source);
  app.save('app.html', html);
  if (js) {
    const config = JSON.parse(readFileSync(path.join(app.root, 'tsconfig.json'), 'utf8'));
    app.save('tsconfig.json', JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, allowJs: true } }));
  }
  if (tools) app.save(js ? 'tools.js' : 'tools.ts', tools);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const plan = async (kind: typeof script | typeof template, token: string, newName?: string) => {
    const file = kind === script ? 'app.ts' : 'app.html';
    const offset = (kind === script ? source : html).indexOf(token);
    expect(offset, token).toBeGreaterThanOrEqual(0);
    return runtime.answerAppQuery({
      inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app',
      kind, cursor: { filePath: path.join(app.root, file), offset: offset + 1, line: 0, character: 0 }, newName,
    });
  };
  return {
    plan,
    replace(next: string) { app.save('app.ts', source = next); },
    replaceProvider(next: string) { app.save(js ? 'tools.js' : 'tools.ts', next); },
    dispose() { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

function edits(result: unknown) {
  const plan = result as SemanticTemplateRenameResult;
  expect(plan.status, plan.displayText).toBe('available');
  return plan.edits.map(edit => [edit.source!.path, edit.oldText, edit.newText, edit.editKind]);
}

test('renaming from either language keeps implicit observable handlers and explicit watch keys connected', async () => {
  const app = await setup(code);
  try {
    for (const kind of [script, template] as const) {
      const field = await app.plan(kind, 'filter', 'searchText');
      expect(edits(field.value)).toEqual([
        ['app.html', 'filter', 'searchText', 'template-usage'],
        ['app.ts', 'filter', 'searchText', 'typescript-reference'],
        ['app.ts', 'filterChanged', 'searchTextChanged', 'typescript-reference'],
        ['app.ts', 'filterChanged', 'searchTextChanged', 'typescript-reference'],
      ]);
      const watched = await app.plan(kind, 'station', 'locationName');
      expect(edits(watched.value)).toEqual([
        ['app.html', 'station', 'locationName', 'template-usage'],
        ['app.ts', 'station', 'locationName', 'typescript-reference'],
        ['app.ts', 'station', 'locationName', 'watch-expression'],
      ]);
    }
    const before = await app.plan(script, 'filter', 'searchText');
    app.replace(code.replace('@observable filter', "@notify({callback:'filterChanged'}) filter"));
    expect(receipt(before)!.isCurrent()).toBe(false);
    const fixed = await app.plan(script, 'filter =', 'searchText');
    expect(edits(fixed.value).map(row => row[1])).toEqual(['filter', 'filter']);
    app.replace(code);
    expect((await app.plan(script, 'filter', 'searchText')).value).toEqual(before.value);
  } finally { app.dispose(); }
});

test('a configured or derived handler is not an unclaimed native TypeScript rename', async () => {
  const app = await setup(code);
  try {
    for (const option of ['', "({callback:'filterChanged'})"]) {
      app.replace(code.replace('@observable filter', `@observable${option} filter`));
      for (const newName of [undefined, 'notifyFilter']) {
        const answer = await app.plan(script, 'filterChanged(value', newName);
        expect(answer.value).toMatchObject({ status: 'not-available', edits: [], reason: 'name-conflict' });
        expect(answer.summary).toContain('filterChanged');
      }
    }
  } finally { app.dispose(); }
});

test('exact observer ownership, destination capture and unproved keys guard both entry points', async () => {
  const ordinary = "station = 'West';";
  const method = 'assignDesk() {}';
  const app = await setup(component(ordinary));
  try {
    for (const [source, why] of [
      [component(`@observable() ${ordinary} locationNameChanged() {}`), 'locationNameChanged'],
      [component(`@observable ${ordinary} stationChanged() {} locationNameChanged() {}`), 'locationNameChanged'],
      [component(`@observable({ callback: select() }) ${ordinary} stationChanged() {}`), 'observable'],
      [component(ordinary, "@observable('station')"), 'observable'],
      [component(`${ordinary} @watch('station.length') ${method}`), 'watch'],
      [component(`${ordinary} @watch('locationName') ${method}`), 'watch'],
      [component(`${ordinary} @watch(key) ${method}`, "const key = 'station';"), 'watch'],
      [component(`${ordinary} @watch('sta\\x74ion') ${method}`), 'watch'],
      [component(`${ordinary} static watches = [{ expression: 'station', callback: 'assignDesk' }]; ${method}`), 'watch'],
      [component(`${ordinary} @watch((vm: any) => vm.station) ${method}`), 'watch'],
    ] as const) {
      app.replace(source);
      for (const kind of [script, template] as const) {
        const answer = await app.plan(kind, kind === script ? 'station =' : 'station', 'locationName');
        expect(answer.value, source).toMatchObject({ status: 'not-available', edits: [] });
        expect(answer.summary.toLowerCase(), source).toContain(why.toLowerCase());
      }
    }
  } finally { app.dispose(); }
}, 120_000);

test('a different receiver, explicit handler or an unrelated key cannot authorize an extra edit', async () => {
  const original = component(`@notify({ callback: 'custom' }) filter = ''; custom() {}
    @watch('station') assignDesk() {} station = 'West'; filterChanged() {}`,
    "class Other { @observable filter = ''; filterChanged() {} }");
  const app = await setup(original);
  try {
    for (const kind of [script, template] as const) {
      const field = await app.plan(kind, kind === script ? "filter = ''; custom" : 'filter', 'searchText');
      expect(edits(field.value).map(row => row[1])).toEqual(['filter', 'filter']);
    }
    const handler = await app.plan(script, 'custom()', 'record');
    expect(handler.value).toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
    const unrelated = await app.plan(script, "filter = ''; filterChanged", 'term');
    expect((unrelated.value as SemanticTemplateRenameResult).edits.every(edit => edit.source?.path === 'app.ts')).toBe(true);
    app.replace(component("station = 'West'; @watch((vm: App) => vm.station) assignDesk() {}"));
    const typed = await app.plan(template, 'station', 'locationName');
    expect(edits(typed.value).map(row => row[1])).toEqual(['station', 'station', 'station']);
  } finally { app.dispose(); }
}, 120_000);

test('do not orphan an inherited handler or a callback also named in a template', async () => {
  const base = "class Base { @observable filter = ''; }";
  const app = await setup(component('filterChanged() {}', base, 'extends Base'), markup + '<button click.trigger="filterChanged()"></button>');
  try {
    for (const source of [component('filterChanged() {}', base, 'extends Base'), code]) {
      app.replace(source);
      for (const kind of [script, template] as const) {
        const answer = await app.plan(kind, 'filter', 'searchText');
        expect(answer.value).toMatchObject({ status: 'not-available', edits: [] });
        expect(answer.summary).toContain('filterChanged');
      }
    }
  } finally { app.dispose(); }
});

test.each([true, false])('follow actual value re-exports, not decorator spelling (Aurelia: %s)', async aurelia => {
  const members = code.replace(header, `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { live as observable, track as watch } from './tools';
    import template from './app.html';`);
  const app = await setup(members, markup, aurelia
    ? "export { observable as live } from '@aurelia/runtime'; export { watch as track } from '@aurelia/runtime-html';"
    : "export function live() {} export function track(_name: string) { return () => {}; }");
  try {
    for (const kind of [script, template] as const) {
      const field = edits((await app.plan(kind, 'filter', 'term2')).value);
      expect(field.filter(edit => edit[1] === 'filterChanged')).toHaveLength(aurelia ? 2 : 0);
      const watched = edits((await app.plan(kind, 'station', 'place')).value);
      expect(watched.filter(edit => edit[3] === 'watch-expression')).toHaveLength(aurelia ? 1 : 0);
    }
  } finally { app.dispose(); }
});

test('watch expression authority follows the receiver including parameter properties and nested typed reads', async () => {
  const box = "class Box { station = 'distant'; }";
  const code = component("constructor(public station: string) {} @watch('station') apply() {}");
  const app = await setup(code, '<p>${station}</p><p>${box.station}</p>');
  try {
    const field = "constructor(public station: string) {}";
    app.replace(component(`${field} box = new Box(); @watch('station') apply() {}`, box));
    for (const kind of [script, template] as const) {
      const cursor = kind === script ? 'station: string' : 'station}';
      const plan = await app.plan(kind, cursor, 'depot');
      expect(edits(plan.value).map(edit => edit[3])).toEqual(['template-usage', 'typescript-reference', 'watch-expression']);
    }
    app.replace(component(`${field} box = new Box(); @watch('box.station') apply() {}`, box));
    for (const kind of [script, template] as const) {
      const inner = await app.plan(kind, kind === script ? "station = 'distant'" : '.station', 'depot');
      expect(inner.value).toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
      expect(inner.summary).toMatch(/watch/iu);
      const other = await app.plan(kind, kind === script ? 'station: string' : 'station}', 'depot');
      expect(edits(other.value).map(edit => edit[3])).toEqual(['template-usage', 'typescript-reference']);
    }
    app.replace(component(`${field} box = new Box(); @watch('box.depot') apply() {}`, box));
    const capture = await app.plan(script, "station = 'distant'", 'depot');
    expect(capture.value).toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
  } finally { app.dispose(); }
});

test('reject callback cross-links, hidden subclasses and unresolved watch arrays', async () => {
  const observable = "@observable station = ''; stationChanged() {}";
  const app = await setup(component(observable));
  try {
    for (const [source, why] of [
      [component(`${observable} @bindable({ callback: 'stationChanged' }) other = '';`)
        .replace('customElement,', 'customElement, bindable,'), 'callback'],
      [component(`${observable} @watch('stationChanged') watchMethod() {}`), 'watch'],
      [component('', "class Base { @observable station = ''; } class Other extends Base { stationChanged() {} }", 'extends Base'), 'stationChanged'],
      [component("station = ''; static watches = [{ expression: selectKey(), callback: 'update' }]; update() {}"), 'watch'],
      [component("station = ''; static watches = [{ expression: (x: any) => x.station, callback: 'update' }]; update() {}"), 'watch'],
    ] as const) {
      app.replace(source);
      for (const kind of [script, template] as const) {
        const plan = await app.plan(kind, 'station', 'destination');
        expect(plan.value, source).toMatchObject({ status: 'not-available', edits: [] });
        expect(plan.summary.toLowerCase(), source).toContain(why.toLowerCase());
      }
    }
  } finally { app.dispose(); }
});

test.each(['const', 'let', 'inert'])('decorator values forwarded by %s are not necessarily import aliases', async mode => {
  const members = code.replace(header, `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { live, observe } from './tools.js';
    const track = observe;
    import template from './app.html';`).replace('@observable filter', '@live filter').replace('@watch(', '@track(');
  const tools = mode === 'inert'
    ? 'function watch() {} function observable() {} export const live = observable; export const observe = watch;'
    : `import { observable } from '@aurelia/runtime'; import { watch } from '@aurelia/runtime-html';
       export ${mode} live = observable; export ${mode} observe = watch;`;
  const app = await setup(members, markup, tools, true);
  try {
    for (const kind of [script, template] as const) {
      const field = await app.plan(kind, 'filter', 'searchText');
      const watched = await app.plan(kind, 'station', 'locationName');
      if (mode === 'let') {
        for (const item of [field, watched]) {
          expect(item.value).toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
        }
      } else {
        expect(edits(field.value).filter(row => row[1] === 'filterChanged')).toHaveLength(mode === 'const' ? 2 : 0);
        expect(edits(watched.value).filter(row => row[3] === 'watch-expression')).toHaveLength(mode === 'const' ? 1 : 0);
      }
    }
  } finally { app.dispose(); }
});

test('notification wrappers are neither exact aliases nor foreign decorators, regardless of spelling', async () => {
  const members = component(`@live filter = ''; station = 'West'; title = '';
    filterChanged() {}
    @track('station') assignDesk() {}`).replace(header,
    `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
     import { live, track } from './tools.js';
     import template from './app.html';`);
  const imports = `import { watch as w } from '@aurelia/runtime-html';
    import { observable as o } from '@aurelia/runtime';`;
  const direct = 'export { w as track, o as live };';
  const app = await setup(members, markup + '<p>${title}</p>', imports + direct, true);
  try {
    for (const provider of [
      'export function track(key) { return w(key); } export function live(...args) { return o(...args); }',
      'export const track = key => w(key); export const live = (...args) => o(...args);',
      'const relay = w; export const track = function(key) { return relay(key); }; export const live = (v, c) => { o(v, c); };',
    ]) {
      app.replaceProvider(imports + provider);
      for (const kind of [script, template] as const) {
        for (const [member, target] of [['station', 'locationName'], ['filter', 'searchText']] as const) {
          expect((await app.plan(kind, member, target)).value, provider)
            .toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
        }
        expect(edits((await app.plan(kind, 'title', 'heading')).value)).toHaveLength(2);
      }
      expect((await app.plan(script, 'filterChanged', 'onFilter')).value).toMatchObject({ status: 'not-available', edits: [] });
    }
    // An accounted-for forwarded literal must not clear an independent open
    // watch on this class, and the proposed spelling can capture that literal.
    app.replace(members.replace("@track('station')", "@track('heading')"));
    for (const kind of [script, template] as const) {
      const capture = await app.plan(kind, 'title', 'heading');
      expect(capture.value).toMatchObject({ status: 'not-available', edits: [] });
      expect(capture.summary).toMatch(/watch/iu);
    }
    app.replace(members.replace("title = '';", "title = ''; static get watches() { return makeWatches(); }"));
    const open = await app.plan(template, 'title', 'heading');
    expect(open.value).toMatchObject({ status: 'not-available', edits: [] });
    expect(open.summary).toMatch(/watch/iu);
    // The call can ignore its argument. Do not equate 'other' with the actual key.
    app.replaceProvider(imports + "export function track(other) { return w('station'); } export function live(...args) {}");
    app.replace(members.replace("@track('station')", "@track('other')"));
    expect((await app.plan(template, 'station', 'locationName')).value).toMatchObject({ status: 'not-available', edits: [] });
    app.replace(members);
    for (const [provider, count] of [
      ['function foreign(k) { return (...args) => {}; } export function track(k) { return foreign(k); } export function live(...args) {}', 2],
      [direct, 3],
    ] as const) {
      app.replaceProvider(imports + provider);
      expect(edits((await app.plan(template, 'station', 'locationName')).value)).toHaveLength(count);
      expect(edits((await app.plan(template, 'filter', 'searchText')).value)).toHaveLength(count);
    }
  } finally { app.dispose(); }
});

test('a provider-only switch to inert arrow decorators named watch and observable drops only framework edits', async () => {
  const members = component(`@observable filter = ''; station = 'West';
    filterChanged() {}
    @watch('station') assignDesk() {}`).replace(header,
    `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
     import { live as observable, track as watch } from './tools.js';
     import template from './app.html';`);
  const real = "export { observable as live } from '@aurelia/runtime'; export { watch as track } from '@aurelia/runtime-html';";
  const inert = `export const live = (value, context) => {};
export const track = name => (method, context) => {};`;
  const app = await setup(members, markup, real, true);
  try {
    for (const [provider, count] of [[real, 3], [inert, 2], [real, 3]] as const) {
      app.replaceProvider(provider);
      for (const kind of [script, template] as const) {
        const station = edits((await app.plan(kind, 'station', 'locationName')).value);
        const filter = edits((await app.plan(kind, 'filter', 'searchText')).value);
        expect(station).toHaveLength(count);
        expect(filter).toHaveLength(count);
        expect(station.some(row => row[3] === 'watch-expression')).toBe(provider === real);
        expect(filter.some(row => row[1] === 'filterChanged')).toBe(provider === real);
      }
    }
    app.replaceProvider('export const live = function () {}; export const track = function () { return () => {}; };');
    expect(edits((await app.plan(script, 'station', 'locationName')).value)).toHaveLength(2);
    for (const track of [
      'let track = name => () => {};',
      'const track = chooseDecorator();',
      'const track = key => frameworkWatch(key);',
    ]) {
      app.replaceProvider(`import { watch as frameworkWatch } from '@aurelia/runtime-html';
        export const live = () => {}; export ${track}`);
      expect((await app.plan(template, 'station', 'locationName')).value)
        .toMatchObject({ status: 'not-available', reason: 'unresolved-candidates', edits: [] });
    }
  } finally { app.dispose(); }
});
