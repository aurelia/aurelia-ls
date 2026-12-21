import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { observationRename } from '../src/api/observation-rename.js';
import { sourceReferenceForProjectTypeScriptSpan } from '../src/api/source-reference.js';
import { createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');
const imports = `import { resolve, IObservation, IObserverLocator } from 'aurelia';
class Item { price = 3; }
class Archived { price = 99; fare = 100; }`;

async function fixture(fields: string, extra = '') {
  const model = readFileSync(script, 'utf8').replace("message = 'Hello semantic runtime';", () => fields)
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
  return {
    model, start,
    async change(text: string) { files.set(script, text); app = await open(); },
    evidence(marker: string, destination: string | null = 'fare') {
      const from = start(marker);
      const emission = app.emission;
      const target = sourceReferenceForProjectTypeScriptSpan(emission.project, script, from, from + 'price'.length);
      return observationRename(emission, target, null, 'price', destination).map(({ state, source, reason }) => {
        expect(source.path).toBe('src/app.ts');
        return { state, reason, start: source.start, text: files.get(script)!.slice(source.start!, source.end!) };
      });
    },
  };
}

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
