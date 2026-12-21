import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { observationRename } from '../src/api/observation-rename.js';
import { sourceReferenceForProjectTypeScriptSpan } from '../src/api/source-reference.js';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');
const imports = `import { resolve, IObservation, IObserverLocator } from 'aurelia';
class Item { price = 3; }
class Archived { price = 99; fare = 100; }`;

async function fixture(fields: string, extra = '', inherits = false) {
  const model = readFileSync(script, 'utf8').replace("message = 'Hello semantic runtime';", () => fields)
    .replace('class App {', inherits ? 'class App extends Base {' : 'class App {')
    .replace('@customElement({', () => [imports, extra, '@customElement({'].join('\n'));
  const files = new Map([[view, '<p>${price}</p>'], [script, model]]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  let app = await open();
  function start(text: string) {
    const index = files.get(script)!.indexOf(text);
    expect(index, text).toBeGreaterThanOrEqual(0);
    return index;
  }
  function cursor(filePath: string) {
    const text = files.get(filePath)!;
    const offset = text.indexOf(filePath === script ? 'price = 7' : 'price}') + 1;
    expect(offset).toBeGreaterThan(0);
    const lines = text.slice(0, offset).split('\n');
    return { filePath, offset, line: lines.length - 1, character: lines.at(-1)!.length };
  }
  return {
    model, start,
    async change(text: string) { files.set(script, text); app = await open(); },
    async hideTemplateUse() { files.set(view, '<p>Quote</p>'); app = await open(); },
    plan(file: string, newName?: string, retainDormantListeners?: true) {
      return app.ask({ kind: file === script ? 'template-rename-from-typescript' : 'template-rename',
        cursor: cursor(file), newName, retainDormantListeners }).value as SemanticTemplateRenameResult;
    },
    refs(file: string) {
      const read = app.ask({ kind: 'template-references', cursor: cursor(file), page: { size: 100 } });
      return { coverage: read.coverage, ...read.value as SemanticTemplateReferencesResult };
    },
    family(marker: string) {
      const from = start(marker);
      return app.emission.typeSystem.readProgramRelatedMemberFamilyByHostPath(script, from, from + 5).family;
    },
    evidence(marker: string, destination: string | null = 'fare', oldName = 'price') {
      const from = start(marker);
      const emission = app.emission;
      const target = sourceReferenceForProjectTypeScriptSpan(emission.project, script, from, from + oldName.length);
      const { family } = emission.typeSystem.readProgramRelatedMemberFamilyByHostPath(script, from, from + oldName.length);
      return observationRename(emission, target, family, oldName, destination).map(({ state, source, reason }) => {
        expect(source.path).toBe('src/app.ts');
        return { state, reason, start: source.start, text: files.get(script)!.slice(source.start!, source.end!) };
      });
    },
  };
}

test('script and template rename keep only exact programmatic dependencies, even without interpolation', async () => {
  const f = await fixture(`price = 7; peer = new Archived();
  private readonly listener = resolve(IObservation);
  binding() {
    const host = this;
    this.listener.watch<number>(host,'price', () => {}, { immediate:false });
    resolve(IObserverLocator).getObserver(this, "price");
    this.listener.watch(this.peer,'price', () => {});
    this.listener.watch(this.peer,'fare', () => {});
    this.price++;
  }`);
  const first = f.start("price', ()");
  const second = f.start('price");');
  for (const file of [view, script]) {
    const refs = f.refs(file);
    expect(refs.coverage).toBe('complete');
    expect(refs.rows.filter(r => r.referenceKind === 'observation-dependency').map(r => r.source?.start))
      .toEqual([first, second]);
    const plan = f.plan(file, 'fare');
    expect(plan.status, plan.displayText).toBe('available');
    expect(plan.edits.map(e => [e.source?.path, e.source?.start, e.source?.end, e.oldText, e.newText])).toEqual([
      ['src/app.html', 5, 10, 'price', 'fare'],
      ...[f.start('price = 7'), first, second, f.start('price++')].map(pos => ['src/app.ts', pos, pos + 5, 'price', 'fare']),
    ]);
  }
  await f.hideTemplateUse();
  expect(f.plan(script)).toMatchObject({ status: 'available', templateReferenceCount: 0 });
  expect(f.plan(script, 'fare').edits).toHaveLength(4);
  await f.change(f.model.replace('readonly listener', 'listener'));
  const blocked = f.plan(script, 'fare');
  expect(blocked).toMatchObject({
    status: 'not-available', reason: 'unresolved-candidates', editBlocker: 'observation-target-unverified', edits: [],
    blockingSource: { path: 'src/app.ts', start: f.start("price', ()") },
  });
  expect(blocked.displayText).toMatch(/mutable.*IObservation/);
  expect(f.refs(script).coverage).toBe('open');
  await f.change(f.model);
  expect(f.plan(script, 'fare').edits).toHaveLength(4);
}, 60_000);

test('a script-only dormant listener reserves editor preparation and rejects only a capturing destination', async () => {
  const f = await fixture(`price = 7;
  binding() { resolve(IObservation).watch(this,'fare', () => {}); }`);
  await f.hideTemplateUse();
  expect(f.plan(script).reason).toBe('no-aurelia-references');
  expect(f.plan(script, undefined, true).status).toBe('available');
  expect(f.plan(script, 'cost', true).edits).toHaveLength(1);
  expect(f.plan(script, 'fare', true)).toMatchObject({
    status: 'not-available', reason: 'name-conflict', edits: [],
    blockingSource: { path: 'src/app.ts', start: f.start("fare',") },
  });
}, 60_000);

test('watch follows the parsed receiver path; getObserver uses one whole property key', async () => {
  const f = await fixture(`price = 7; item = new Item(); peer = new Archived();
  private readonly listener = resolve(IObservation);
  binding() {
    const host = this;
    this.listener.watch<number>(host,'price', v => void v);
    resolve(IObservation).watch(this,'price + item.price', v => void v);
    resolve(IObservation).watch(this.item,'price', v => void v);
    this.listener.watch(this.peer,'price', v => void v);
    this.listener.watch(this.peer,'fare', v => void v);
    const locator = resolve(IObserverLocator);
    locator.getObserver(this,'price');
    locator.getObserver(this,'item.price');
    locator.getExpressionObserver(this,'item.price');
    locator.getAccessor(this,"price");
  }`);
  const hits = (marker: string) => f.evidence(marker).filter(hit => hit.state !== 'receiver')
    .map(hit => [hit.state, hit.start, hit.text]);
  expect(hits('price = 7')).toEqual([
    ['exact', f.start("price', v"), 'price'],
    ['exact', f.start('price +'), 'price'],
    ['exact', f.start("getObserver(this,'price") + "getObserver(this,'".length, 'price'],
    ['exact', f.start('price");'), 'price'],
  ]);
  expect(hits('price = 3')).toEqual([
    ['exact', f.start("item.price',") + 5, 'price'],
    ['exact', f.start("this.item,'price") + "this.item,'".length, 'price'],
    ['exact', f.start("getExpressionObserver(this,'item.price") + "getExpressionObserver(this,'item.".length, 'price'],
  ]);
  expect(f.evidence('item = new', 'record', 'item').filter(r => r.state === 'exact').map(r => r.start)).toEqual([
    f.start("item.price',"), f.start("getExpressionObserver(this,'item.") + "getExpressionObserver(this,'".length,
  ]);
}, 60_000);

test('a branching listener can capture an observed destination on just one arm', async () => {
  const f = await fixture(`active = true; item = new Item(); peer = new Archived(); other = new Archived();
  binding() {
    resolve(IObservation).watch(this, '(active ? item : peer).fare', () => {});
    resolve(IObservation).watch(this, '(active ? peer : other).fare', () => {});
  }`);
  expect(f.evidence('price = 3').filter(hit => hit.state !== 'receiver'))
    .toMatchObject([{ state: 'uncertain', start: f.start("fare',"), text: 'fare' }]);
  expect(f.evidence('price = 3', 'amount').filter(hit => hit.state !== 'receiver')).toEqual([]);
}, 60_000);

test('a dormant lookup captures only on its actual receiver, and recovers after editing the call', async () => {
  const f = await fixture(`price = 7; item = new Item(); peer = new Archived();
  private readonly listener = resolve(IObservation);
  binding() {
    const host = this;
    this.listener.watch<number>(host,'fare', () => {}, { immediate:false });
    this.listener.watch(this.item,'fare', () => {});
    this.listener.watch(this.peer,'fare', () => {});
  }`);
  expect(f.evidence('price = 7', null)).toMatchObject([{ state: 'receiver' }]);
  expect(f.evidence('price = 3')).toMatchObject([{ state: 'capture', start: f.start("this.item,'fare") + "this.item,'".length }]);
  for (let i = 0; i < 2; i++) {
    expect(f.evidence('price = 7')).toMatchObject([{ state: 'capture', text: 'fare', start: f.start("fare',") }]);
    expect(f.evidence('price = 7', 'cost')).toMatchObject([{ state: 'receiver' }]);
    await f.change(f.model.replace("host,'fare'", "host,'price'"));
    expect(f.evidence('price = 7')).toMatchObject([{ state: 'exact', text: 'price' }]);
    await f.change(f.model);
  }
}, 60_000);

test('mutable service, mixed receivers, indirect keys and non-literal source spellings are not exact edits', async () => {
  const f = await fixture(`price = 7; observer = resolve(IObservation);
  binding(other: App | Archived) {
    const key = 'price';
    this.observer.watch(this,'price', () => {});
    resolve(IObservation).watch(other,'price', () => {});
    resolve(IObserverLocator).getObserver(this, key);
    resolve(IObservation).watch(this,'\\u0070rice', () => {});
  }`);
  expect(f.evidence('price = 7')).toMatchObject([
    { state: 'uncertain', reason: expect.stringMatching(/mutable.*IObservation/), text: 'price' },
    { state: 'uncertain', reason: expect.stringMatching(/receiver/), text: 'price' },
    { state: 'uncertain', reason: expect.stringMatching(/indirect/), text: 'key' },
    { state: 'uncertain', reason: expect.stringMatching(/escaped/), text: "'\\u0070rice'" },
  ]);
}, 60_000);

test('same-named methods and shadowing bindings are not framework evidence', async () => {
  const f = await fixture(`price = 7;
  binding() {
    const local = { watch(target: object, key:string) {}, getObserver(target: object, key:string) {} };
    function resolve(token: unknown) { return local; }
    resolve(IObservation).watch(this,'price');
    resolve(IObserverLocator).getObserver(this,'fare');
    local.getObserver(this,'price');
  }`);
  expect(f.evidence('price = 7')).toEqual([]);
  expect(f.evidence('price = 7', null)).toEqual([]);
}, 60_000);

test('one inherited listener cannot be rewritten for just one of its receivers', async () => {
  const f = await fixture('price = 7;', `class Base {
    readonly watch = resolve(IObservation);
    binding() { this.watch.watch(this, 'price', () => {}); }
  }
  class Other extends Base { price = 3; }`, true);
  const blocked = f.plan(script, 'fare');
  expect(blocked).toMatchObject({
    status: 'not-available', edits: [], blockingSource: { start: f.start("price',") },
  });
  expect(blocked.displayText).toMatch(/inherited observer/);
  await f.change(f.model.replace('App extends Base', 'App'));
  expect(f.plan(script, 'fare').edits).toHaveLength(2);
}, 60_000);

test('constructor, container and class-token evidence survive while a named weak selector needs review', async () => {
  const f = await fixture(`price = 7; static inject = [IObservation];
  constructor(private readonly service: IObservation) {}
  binding(container: IContainer) {
    this.service.watch(this,'price', () => {});
    container.get(IObserverLocator).getObserver(this,'price');
    resolve(ObserverLocator).getObserver(this,'price');
    this.service.watch(this, select, () => {});
  }`, `import {IContainer} from 'aurelia';
    import {ObserverLocator} from '@aurelia/runtime';
    function select(row:any) { return row.price; }`);
  expect(f.plan(script, 'fare')).toMatchObject({
    status: 'not-available', edits: [], blockingSource: { start: f.start('price; }') },
  });
  await f.change(f.model.replace('row:any', 'row:App'));
  const plan = f.plan(view, 'fare');
  expect(plan.status, plan.displayText).toBe('available');
  expect(plan.edits.filter(e => e.editKind === 'observation-dependency')).toHaveLength(3);
  expect(plan.edits.some(e => e.source?.start === f.start('price; }'))).toBe(true);
}, 60_000);

test('an object shorthand also names the payload; an explicit payload key is never edited', async () => {
  const f = await fixture(`price = 7; badge = 0;
  binding() {
    resolve(IObservation).watch<{ price:number }>(this, '{price}', value => { this.badge = value.price; });
  }`);
  const blocked = f.plan(script, 'fare');
  expect(blocked).toMatchObject({
    status: 'not-available', reason: 'unresolved-candidates', edits: [], blockingSource: { start: f.start("{price}") + 1 },
  });
  expect(blocked.displayText).toMatch(/payload key.*price: price/);
  await f.change(f.model.replace("'{price}'", "'{price: price}'"));
  const plan = f.plan(view, 'fare');
  expect(plan.status, plan.displayText).toBe('available');
  expect(plan.edits.filter(e => e.source?.path === 'src/app.ts').map(e => e.source?.start)).toEqual([
    f.start('price = 7'), f.start("price}'"),
  ]);
}, 60_000);

test('a dependency path can reach a dictionary value, a tuple slot or an indirect spelling', async () => {
  const f = await fixture(`rows: Record<string, Item> = { live: new Item() };
  slots: [Item, Archived] = [new Item(), new Archived()];
  binding(useLive: boolean) {
    const watch = resolve(IObservation);
    watch.watch(this,'rows.live.price', () => {});
    watch.watch(this,"rows['live'].price", () => {});
    watch.watch(this,'slots[0].price', () => {});
    watch.watch(this,'slots[1].price', () => {});
    const route: string = 'rows.live.' + 'price';
    const choice = useLive ? 'rows.live.fare' : 'rows.live.tax';
    watch.watch(this,route, () => {});
    watch.watch(this,choice, () => {});
  }`);
  expect(f.evidence('price = 3').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'exact', start: f.start('rows.live.price') + 'rows.live.'.length },
    { state: 'exact', start: f.start("rows['live'].price") + "rows['live'].".length },
    { state: 'exact', start: f.start('slots[0].price') + 'slots[0].'.length },
    { state: 'uncertain', text: 'route', reason: expect.stringMatching(/indirect/) },
    { state: 'uncertain', text: 'choice', reason: expect.stringMatching(/indirect/) },
  ]);
}, 60_000);

test('getComputedObserver has a writable key and separate dependency expressions', async () => {
  const f = await fixture(`price = 7; total = 0; item = new Item();
  binding() {
    const locator = resolve(IObserverLocator);
    locator.getComputedObserver(this, 'total', { get: () => this.price * 2 }, { deps: ['price', 'item.price'] });
  }`);
  expect(f.evidence('price = 7').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'exact', start: f.start("price', 'item") },
  ]);
  expect(f.evidence('price = 3')).toMatchObject([{ state: 'exact', start: f.start('item.price') + 5 }]);
  expect(f.evidence('total = 0', 'sum', 'total').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'exact', start: f.start("total',") },
  ]);
  await f.change(f.model.replace("['price',", "['fare',"));
  expect(f.plan(script, 'fare')).toMatchObject({ reason: 'name-conflict', edits: [], blockingSource: { start: f.start("fare',") } });
}, 60_000);

test('typed selectors stay in the checker family; weak aliases and destructuring retain a disputed site', async () => {
  const f = await fixture(`price = 7; peer = new Archived();
  binding() {
    const watch = resolve(IObservation);
    watch.watch(this, (value:App) => value?.price, () => {});
    watch.watch(this, (value:App) => this.peer.price + value.price, () => {});
    const select = (value:any) => { const alias = value; return alias.price; };
    watch.watch(this, select, () => {});
    watch.watch(this, ({price: cost}:any) => cost, () => {});
    watch.watch(this, (value:any) => value.fare, () => {});
  }`);
  const references = f.family('price = 7')!.references.map(site => site.start);
  expect(references).toContain(f.start('price, ()'));
  expect(references).not.toContain(f.start('price +'));
  expect(f.evidence('price = 7').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'uncertain', start: f.start('price; }'), text: 'price' },
    { state: 'uncertain', start: f.start('price: cost'), text: 'price' },
    { state: 'uncertain', start: f.start('fare, ()'), text: 'fare' },
  ]);
}, 60_000);

test('renamed imports, namespace services, optional paths and asserted aliases preserve the owner distinction', async () => {
  const f = await fixture(`price = 7; item = new Item();
  binding() {
    const service = request(au.IObservation);
    service.watch(this, 'item?.price', () => {});
    au.resolve(au.IObserverLocator).getObserver(this, 'price');
    const hidden: any = this;
    service.watch(hidden, 'price', () => {});
    service.watch(this.item, 'price', () => {});
  }`, "import * as au from 'aurelia'; import { resolve as request } from 'aurelia';");
  expect(f.evidence('price = 7').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'exact', text: 'price' }, { state: 'uncertain', reason: expect.stringMatching(/receiver/), text: 'price' },
  ]);
  expect(f.evidence('price = 3').filter(r => r.state !== 'receiver')).toMatchObject([
    { state: 'exact', text: 'price', start: f.start("item?.price") + 6 },
    { state: 'exact', text: 'price', start: f.start("this.item, 'price") + "this.item, '".length },
  ]);
}, 60_000);
