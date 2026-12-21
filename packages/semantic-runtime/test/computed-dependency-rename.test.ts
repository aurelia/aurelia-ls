import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');

async function quote(fields: string, markup: string, prefix = '') {
  const model = readFileSync(script, 'utf8')
    .replace('@customElement({', () => "import {computed as calc} from 'aurelia';\n" + prefix + '\n@customElement({')
    .replace("message = 'Hello semantic runtime';", () => fields);
  const files = new Map([[view, markup], [script, model]]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  let app = await open();
  function cursor(filePath: string, marker: string) {
    const input = files.get(filePath)!;
    const offset = input.indexOf(marker) + 1;
    expect(offset).toBeGreaterThan(0);
    const prefix = input.slice(0, offset).split('\n');
    return { filePath, offset, line: prefix.length - 1, character: prefix.at(-1)!.length };
  }
  return {
    model,
    async change(file: string, text: string) { files.set(file, text); app = await open(); },
    refs(file: string, token: string) {
      const read = app.ask({ kind: 'template-references', cursor: cursor(file, token), page: { size: 100 } });
      return { coverage: read.coverage, ...read.value as SemanticTemplateReferencesResult };
    },
    plan(file: string, token: string, newName?: string, retainDormantListeners?: true) {
      const read = app.ask({ kind: file === script ? 'template-rename-from-typescript' : 'template-rename',
        cursor: cursor(file, token), newName, retainDormantListeners });
      return { coverage: read.coverage, ...read.value as SemanticTemplateRenameResult };
    },
    dispose() { runtime.retireWorkspaceIncarnation(); },
  };
}

const form = '<p>${price}</p><p>${total}</p><button click.trigger="increase()">Change</button>';
const body = "price = 7; qty = 2; @calc('price') get total() { return this.price * this.qty; } increase() { this.price++; }";

test('both rename origins keep the explicitly observed price; a script-only dependency is not native fallback', async () => {
  const q = await quote(body, form, "// 🧾\r\nclass Other { price = 3; @calc('price') get total() { return this.price; } }");
  try {
    const start = q.model.indexOf("'price'", q.model.indexOf('price = 7')) + 1;
    const source = { start, end: start + 'price'.length, path: 'src/app.ts' };
    for (const [file, marker] of [[view, 'price}'], [script, 'price = 7']] as const) {
      const refs = q.refs(file, marker);
      expect.soft(refs.rows.filter(row => row.referenceKind === 'computed-dependency')).toMatchObject([{ source }]);
      const plan = q.plan(file, marker, 'fare');
      expect.soft(plan, plan.displayText).toMatchObject({ status: 'available', coverage: 'complete' });
      const marks = [...q.model.matchAll(/\bprice\b/g)].filter(m => m.index! >= q.model.indexOf('price = 7'));
      expect.soft(plan.edits.map(e => [e.source?.path, e.source?.start, e.oldText, e.newText])).toEqual([
        ['src/app.html', form.indexOf('price'), 'price', 'fare'],
        ...marks.map(m => ['src/app.ts', m.index, 'price', 'fare']),
      ]);
      expect.soft(plan.edits.filter(e => e.editKind === 'computed-dependency')).toMatchObject([{ source }]);
    }
    expect(q.plan(script, 'price = 3', 'fare').edits).toHaveLength(3);
    await q.change(view, '<p>${total}</p>');
    expect(q.plan(script, 'price = 7')).toMatchObject({ status: 'available', templateReferenceCount: 0 });
    expect(q.plan(script, 'price = 7', 'fare').edits).toHaveLength(4);
    expect(q.plan(script, 'qty =', 'units').reason).toBe('no-aurelia-references');
  } finally { q.dispose(); }
}, 60_000);

test('trace an explicit path through its receiver and reserve a dangerous destination, not a peer', async () => {
  const q = await quote(`
    line = new Line(); peer = new Peer();
    @calc({ deps: ['line.price', 'peer.price'] }) get total() { return this.line.price + this.peer.price; }
    @calc("line.price") tax() { return this.line.price * 0.1; }
    @calc("line.net") get discounted() { return this.line.price; }
  `, '<p>${line.price} ${total} ${tax()}</p>', 'class Line { price = 4; } class Peer { price = 2; }');
  try {
    for (const [file, marker] of [[view, 'price}'], [script, 'price = 4']] as const) {
      const plan = q.plan(file, marker, 'fare');
      const nested = plan.edits.filter(e => e.editKind === 'computed-dependency');
      expect.soft(nested.map(e => e.source?.start), plan.displayText).toEqual([
        q.model.indexOf("'line.price'") + 6, q.model.indexOf('"line.price"') + 6,
      ]);
      expect.soft(q.plan(file, marker, 'net')).toMatchObject({
        status: 'not-available', reason: 'name-conflict', edits: [], blockingSource: { start: q.model.indexOf('net"') },
      });
    }
    const root = q.plan(script, 'line = new', 'record');
    expect(root.edits.filter(e => e.editKind === 'computed-dependency')).toHaveLength(3);
  } finally { q.dispose(); }
}, 60_000);

test('a disputed key names its real source through repair and rollback without blocking unrelated members', async () => {
  const q = await quote(body, form, "const savedKey = 'price';");
  try {
    for (const [argument, token] of [
      [String.raw`'pr\x69ce'`, String.raw`'pr\x69ce'`],
      ['savedKey', 'savedKey'],
      ['{deps: [savedKey]}', 'savedKey'],
      ['(vm: any) => vm.price', 'price'],
    ] as const) {
      const current = q.model.replace("@calc('price')", '@calc(' + argument + ')');
      await q.change(script, current);
      const start = current.indexOf(token, current.indexOf('@calc('));
      const source = { start, end: start + token.length, path: 'src/app.ts' };
      const expected = { coverage: 'open', editBlocker: 'observation-target-unverified',
        candidateRows: [{ candidateReason: 'observation-target-unverified', source }] };
      for (const [file, marker] of [[script, 'price = 7'], [view, 'price}']] as const) {
        expect.soft(q.refs(file, marker), argument).toMatchObject(expected);
        for (const proposed of [undefined, 'fare']) {
          const denied = q.plan(file, marker, proposed);
          expect.soft(denied, argument + ': ' + denied.displayText)
            .toMatchObject({ ...expected, reason: 'unresolved-candidates', blockingSource: source, edits: [] });
        }
      }
      expect.soft(q.plan(view, 'increase()', 'raise').edits, argument).toHaveLength(2);
      await q.change(script, q.model);
      expect(q.plan(script, 'price = 7', 'fare').edits).toHaveLength(5);
    }
  } finally { q.dispose(); }
}, 90_000);

test('a disputed key does not erase the other entries of a nested dependency list', async () => {
  const q = await quote("line = new Line(); qty = 2; @calc('line.price') get total() { return this.line.price * this.qty; }",
    '<p>${line.price} ${total}</p>', "class Line { price = 7; } const qtyKey = 'qty'; const path = 'line.price'; const deps = [path];");
  try {
    for (const [args, token] of [
      ["'line.price', qtyKey", 'price'],
      ["{ deps: ['line.price', qtyKey] }", 'price'],
      ['path', 'path'],
      ['{ deps: [path] }', 'path'],
      ['{ deps }', 'deps'],
      ["{ ['deps']: ['line.price'] }", 'price'],
      ["qtyKey ? { deps: ['line.price'] } : { deps: ['qty'] }", 'price'],
    ] as const) {
      const current = q.model.replace("@calc('line.price')", '@calc(' + args + ')');
      await q.change(script, current);
      const start = current.indexOf(token, current.indexOf('@calc('));
      for (const [file, marker] of [[view, 'price}'], [script, 'price = 7']] as const) {
        const plan = q.plan(file, marker, 'fare');
        expect.soft(plan, args + ': ' + plan.displayText).toMatchObject({
          status: 'not-available', editBlocker: 'observation-target-unverified', edits: [],
          blockingSource: { start, end: start + token.length },
        });
      }
    }
  } finally { q.dispose(); }
}, 90_000);

test('a shared decorator value and a shared options object do not authorize replacing an initializer', async () => {
  const q = await quote(body, form, "const options = { deps: ['price'] }; const derive = calc('price'); const alias = derive;");
  try {
    for (const [site, expected] of [['@derive', 'derive'], ['@calc(options)', 'options'], ['@alias', 'alias']] as const) {
      const current = q.model.replace("@calc('price')", site);
      await q.change(script, current);
      const start = current.indexOf(expected, current.indexOf(site));
      expect(q.plan(view, 'price}', 'fare'), site).toMatchObject({
        status: 'not-available', editBlocker: 'observation-target-unverified', edits: [],
        blockingSource: { start, end: start + expected.length },
      });
      expect(q.plan(view, 'increase()', 'raise').edits).toHaveLength(2);
    }
  } finally { q.dispose(); }
}, 60_000);

test('typed selectors, automatic tracking and disjoint namesakes do not create extra dependency edits', async () => {
  const q = await quote(body, form, "function computed(...keys: string[]) { return function() {}; } const observe = calc;");
  try {
    for (const replacement of [
      '', '@computed("price")', '@calc({ flush: "sync" })', '@calc((vm: App) => vm.price)',
      '@calc({ deps: (vm: App) => vm.price })', '@observe("price")',
    ]) {
      const current = q.model.replace("@calc('price')", replacement);
      await q.change(script, current);
      const rename = q.plan(view, 'price}', 'fare');
      expect.soft(rename.status, replacement + ': ' + rename.displayText).toBe('available');
      const keys = rename.edits.filter(edit => edit.editKind === 'computed-dependency');
      expect.soft(keys, replacement).toHaveLength(replacement.startsWith('@observe') ? 1 : 0);
      expect.soft(rename.edits, replacement).toHaveLength(
        replacement.startsWith('@observe') || replacement.includes('vm.price') ? 5 : 4);
    }
  } finally { q.dispose(); }
}, 90_000);

test('a named selector with a typed receiver already belongs to the TypeScript family', async () => {
  const q = await quote(body.replace("@calc('price')", "@calc({ deps: select })"), form,
    'function select(vm: App) { return vm.price; }');
  try {
    const plan = q.plan(view, 'price}', 'fare');
    const start = q.model.indexOf('vm.price') + 3;
    expect(plan.edits.filter(edit => edit.source?.start === start), plan.displayText)
      .toMatchObject([{ editKind: 'typescript-reference', oldText: 'price', newText: 'fare' }]);
    const current = q.model.replace('vm: App', 'vm: any');
    await q.change(script, current);
    expect(q.plan(view, 'price}', 'fare')).toMatchObject({
      editBlocker: 'observation-target-unverified', edits: [], blockingSource: { start },
    });
    expect(q.plan(view, 'increase()', 'raise').edits).toHaveLength(2);
  } finally { q.dispose(); }
}, 60_000);

test('the editor keeps a sole receiver for a later destination without treating it as a use', async () => {
  const q = await quote(body.replace("@calc('price')", "@calc('fare')"), '<p>${total}</p>');
  try {
    expect(q.refs(script, 'price = 7').rows.some(r => r.referenceKind === 'computed-dependency')).toBe(false);
    expect(q.plan(script, 'price = 7')).toMatchObject({ reason: 'no-aurelia-references' });
    expect(q.plan(script, 'price = 7', undefined, true)).toMatchObject({ status: 'available', edits: [] });
    expect(q.plan(script, 'price = 7', 'fare', true)).toMatchObject({
      reason: 'name-conflict', edits: [], blockingSource: { start: q.model.indexOf('fare') },
    });
    expect(q.plan(script, 'price = 7', 'amount', true).edits).toHaveLength(3);
  } finally { q.dispose(); }
}, 60_000);

test('a string index into a dictionary still selects the dependency on the value, not on the dictionary', async () => {
  const q = await quote(`
    lines: Record<string,Line> = { live: new Line() };
    @calc('lines.live.price') get total() { return this.lines.live.price; }
  `, '<p>${lines.live.price} ${total}</p>', 'class Line { price = 3; }');
  try {
    const plan = q.plan(script, 'price = 3', 'fare');
    const start = q.model.indexOf("price'");
    expect(plan.edits.filter(edit => edit.editKind === 'computed-dependency'), plan.displayText)
      .toMatchObject([{ source: { start, end: start + 5 }, oldText: 'price', newText: 'fare' }]);
  } finally { q.dispose(); }
}, 60_000);

test('a quoted dependency selects only its key; an indirect lookup or call needs a new review', async () => {
  const q = await quote(`
    line = new Line(); key = 'price'; choose() { return this.line; }
    @calc("line['price']") get total() { return this.line.price * 2; }
  `, '<p>${line.price} ${total}</p>', 'class Line { price = 7; }');
  try {
    const start = q.model.indexOf("['price']") + 2;
    const origins = [[view, 'price}'], [script, 'price = 7']] as const;
    const exact = () => {
      for (const [file, marker] of origins) {
        const plan = q.plan(file, marker, 'fare');
        expect(plan.status, plan.displayText).toBe('available');
        expect(plan.edits.filter(edit => edit.editKind === 'computed-dependency')).toMatchObject([
          { source: { start, end: start + 5 }, oldText: 'price', newText: 'fare' },
        ]);
        // The same text initializing key isn't itself a dependency.
        expect(plan.edits.some(edit => edit.source?.start === q.model.indexOf("'price'") + 1)).toBe(false);
      }
    };
    exact();
    for (const access of ['line[key]', 'choose().price']) {
      const current = q.model.replace("line['price']", access);
      await q.change(script, current);
      for (const [file, marker] of origins) {
        const plan = q.plan(file, marker, 'fare');
        expect.soft(plan, access + ': ' + plan.displayText).toMatchObject({
          status: 'not-available', coverage: 'open', editBlocker: 'observation-target-unverified', edits: [],
          blockingSource: { path: 'src/app.ts' },
        });
      }
    }
    await q.change(script, q.model);
    exact();
  } finally { q.dispose(); }
}, 60_000);

test('a branching expression must agree on the owner of the property after the branch', async () => {
  const q = await quote(`
    active = true; line = new Line(); peer = new Peer(); other = new Peer(); second = new Line();
    maybe: Line | undefined = this.line; opaque: any = this.peer;
    @calc('(active ? line : peer).price') get total() { return this.line.price; }
  `, '<p>${line.price} ${total}</p>', 'class Line { price = 3; } class Peer { price = 5; }');
  try {
    for (const [branch, kind] of [
      ['active ? line : peer', 'uncertain'],
      ['maybe ?? peer', 'uncertain'],
      ['active ? line : opaque', 'uncertain'],
      ['active ? peer : other', 'unrelated'],
      ['active ? line : second', 'exact'],
    ] as const) {
      const current = q.model.replace('active ? line : peer', branch);
      await q.change(script, current);
      const start = current.indexOf("price'");
      for (const [file, marker] of [[view, 'price}'], [script, 'price = 3']] as const) {
        const plan = q.plan(file, marker, 'fare');
        if (kind === 'uncertain') {
          expect.soft(plan, branch).toMatchObject({
            status: 'not-available', editBlocker: 'observation-target-unverified', edits: [], blockingSource: { start },
          });
        } else {
          expect.soft(plan.status, branch).toBe('available');
          const edits = plan.edits.filter(edit => edit.editKind === 'computed-dependency');
          expect.soft(edits.map(edit => edit.source?.start), branch).toEqual(kind === 'exact' ? [start] : []);
        }
      }
    }
  } finally { q.dispose(); }
}, 60_000);

test('one inherited decorator cannot be rewritten for just one descendant', async () => {
  const q = await quote('price = 7;', '<p>${price}</p><p>${total}</p>', `
    class Base { @calc('price') get total() { return 1; } }
    class Other extends Base { price = 3; }
  `);
  try {
    const inherited = q.model.replace('class App {', 'class App extends Base {');
    await q.change(script, inherited);
    const plan = q.plan(view, 'price}', 'fare');
    expect(plan, plan.displayText).toMatchObject({
      coverage: 'open', editBlocker: 'observation-target-unverified', edits: [],
      blockingSource: { start: inherited.indexOf("'price'") + 1 },
    });
    await q.change(script, inherited.replace('class App extends Base', 'class App'));
    expect(q.plan(view, 'price}', 'fare').edits).toHaveLength(2);
  } finally { q.dispose(); }
}, 60_000);
