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
