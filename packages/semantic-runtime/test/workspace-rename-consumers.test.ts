import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticRuntimeAppQueryRequest, SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';

const app = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { Card } from '@ui/card';
import type { Quote } from '@model/quote';
import template from './app.html';
@customElement({ name: 'price-list', template, dependencies: [Card] })
export class App { active!: Quote; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const card = `import { customElement, bindable } from '@aurelia/runtime-html';
import type { Quote } from '@model/quote';
import template from './card.html';
@customElement({ name: 'price-card', template }) export class Card { @bindable quote!: Quote; unused = 0; }`;
const parent = '<price-card quote.bind="active"></price-card>';
const template = '<b>${quote.code}</b>';
const model = 'export interface Quote { code: string }';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'shared-card-'));
  const dependency = fileURLToPath(new URL('../node_modules/@aurelia/', import.meta.url)).replaceAll('\\', '/');
  const save = (name: string, value: string) => writeFileSync(path.join(root, name), value);
  const config = (location: string) => JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
      paths: { '@ui/*': [location], '@model/*': ['./*'], '@aurelia/*': [dependency + '*/dist/types/index.d.ts'] },
    },
  });
  for (const id of ['buyer', 'seller']) {
    mkdirSync(path.join(root, id));
    save(id + '/app.ts', app);
    save(id + '/app.html', parent);
    save(id + '/card.ts', card);
    save(id + '/card.html', template);
    save(id + '/quote.ts', model);
    save(id + '/typings.d.ts', "declare module '*.html' { const value:string; export default value; }");
    save(id + '/tsconfig.json', config('./*'));
    save(id + '/package.json', JSON.stringify({ name: id, private: true, dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' } }));
  }
  save('package.json', JSON.stringify({ private: true, workspaces: ['buyer', 'seller'] }));
  const query = (name: string, source: string, member: string, newName?: string): SemanticRuntimeAppQueryRequest => {
    const filePath = path.join(root, 'buyer', name);
    const offset = source.lastIndexOf(member) + 1;
    expect(offset).toBeGreaterThan(0);
    const lines = source.slice(0, offset).split('\n');
    const cursor = { filePath, line: lines.length - 1, character: lines.at(-1)!.length };
    return {
      kind: name.endsWith('.html') ? 'template-rename' : 'template-rename-from-typescript',
      cursor, sourceFilePath: filePath, newName, analysisDepth: 'binding-observation', inquiryProfile: 'lsp-cursor',
      diagnosticProjection: 'type-projection', includeAuthoringTemplates: true, appRetention: 'retain-app',
    };
  };
  return { root, save, query, config, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

const refused = { coverage: 'open', value: { status: 'not-available', reason: 'shared-template-targets', edits: [] } };

test('sibling usage is a rename input, not another app to construct or a claim on all peers', async () => {
  const f = fixture();
  const runtime = await createSemanticRuntime({ workspaceRoot: f.root });
  const selected = f.query('card.html', template, 'code', 'sku');
  try {
    const first = await runtime.answerAppQuery(selected);
    expect((first.value as SemanticTemplateRenameResult).edits.map(e => e.source?.path).sort())
      .toEqual(['buyer/card.html', 'buyer/quote.ts']);
    f.save('seller/tsconfig.json', f.config('../buyer/*'));
    expect(receipt(first)!.isCurrent()).toBe(false);
    for (const name of [undefined, 'sku']) {
      for (const input of [
        f.query('quote.ts', model, 'code', name), f.query('card.html', template, 'code', name),
        f.query('app.html', parent, 'quote', name), f.query('card.ts', card, 'quote!', name),
      ]) expect(await runtime.answerAppQuery(input)).toMatchObject(refused);
    }
    const blocked = await runtime.answerAppQuery(selected);
    expect(blocked).toMatchObject(refused);
    expect(await runtime.answerAppQuery(f.query('app.html', parent, 'active', 'current')))
      .toMatchObject({ value: { status: 'available' } });
    expect(await runtime.answerAppQuery(f.query('card.ts', card, 'unused', 'local')))
      .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
    expect(runtime.sessionAnalysisCacheOverview().value).toMatchObject({ cachedAppCount: 1, typeSystemProjectCount: 1 });
    f.save('seller/tsconfig.json', f.config('./*'));
    expect(receipt(blocked)!.isCurrent()).toBe(false);
    expect(await runtime.answerAppQuery(selected)).toMatchObject({ value: { status: 'available' } });
  } finally { runtime.retireWorkspaceIncarnation(); f.dispose(); }
}, 60_000);

test('barrel, markup and member edges are independent of project-relative names and warm history', async () => {
  const f = fixture();
  const local = "export * as kit from './card.js';";
  f.save('seller/barrel.ts', local);
  const runtime = await createSemanticRuntime({ workspaceRoot: f.root });
  const member = f.query('card.html', template, 'code', 'sku');
  const bindable = f.query('card.ts', card, 'quote!', 'cost');
  const available = { value: { status: 'available' } };
  try {
    f.save('seller/app.ts', app.replace("import { Card } from '@ui/card';", "import { kit } from './barrel';")
      .replace('[Card]', '[kit.Card]'));
    const separate = await runtime.answerAppQuery(bindable);
    expect(separate).toMatchObject(available);
    f.save('seller/barrel.ts', "export * as kit from '../buyer/card.js';");
    expect(receipt(separate)!.isCurrent()).toBe(false);
    expect(await runtime.answerAppQuery(bindable)).toMatchObject(refused);
    f.save('seller/barrel.ts', local);
    f.save('seller/app.ts', app.replace("import { Card } from '@ui/card';", '').replace(', dependencies: [Card]', ''));
    const unshared = await runtime.answerAppQuery(bindable);
    expect(unshared).toMatchObject(available);
    f.save('seller/app.html', '<import from="../buyer/card"></import>' + parent);
    expect(receipt(unshared)!.isCurrent()).toBe(false);
    expect(await runtime.answerAppQuery(bindable)).toMatchObject(refused);
    f.save('seller/app.html', parent);
    f.save('seller/app.ts', app);
    f.save('seller/card.ts', card.replace('./card.html', '../buyer/card.html'));
    expect(await runtime.answerAppQuery(member)).toMatchObject(refused);
    f.save('seller/card.ts', card);
    expect(await runtime.answerAppQuery(member)).toMatchObject(available);
    f.save('seller/card.ts', card.replace('@model/quote', '../buyer/quote'));
    expect(await runtime.answerAppQuery(member)).toMatchObject(refused);
    expect(await runtime.answerAppQuery(bindable)).toMatchObject(available);
  } finally { runtime.retireWorkspaceIncarnation(); f.dispose(); }
}, 60_000);

test('a late peer import invalidates the managed proof even when the owner and edited files did not change', async () => {
  const f = fixture();
  f.save('seller/tsconfig.json', JSON.stringify({ extends: './base.json', include: ['*.ts'] }));
  f.save('seller/base.json', f.config('./*'));
  f.save('buyer/app.html', '<price-card></price-card>');
  f.save('buyer/card.html', '<b>Preview</b>');
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: f.root });
  const edit = f.query('card.ts', card, 'quote!', 'cost');
  try {
    const local = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(edit));
    try {
      expect(local.value).toMatchObject({ value: { reason: 'no-aurelia-references', edits: [] } });
      expect(await session.run(context => context.tryAbsorbReceipt(local.receipt))).toBe(true);
      f.save('seller/base.json', f.config('../buyer/*'));
      expect(await session.run(context => context.tryAbsorbReceipt(local.receipt))).toBe(false);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(edit))).toMatchObject(refused);
      f.save('seller/base.json', f.config('./*'));
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(edit)))
        .toMatchObject({ value: { reason: 'no-aurelia-references' } });
    } finally { local.receipt.dispose(); }
  } finally { await session.dispose(); f.dispose(); }
}, 60_000);

test('a package link is consumer evidence; missing and unreadable imports are distinct', async () => {
  const f = fixture();
  const dependency = path.join(f.root, 'node_modules', 'cards');
  mkdirSync(path.dirname(dependency));
  symlinkSync(path.join(f.root, 'buyer'), dependency, process.platform === 'win32' ? 'junction' : 'dir');
  f.save('seller/app.ts', app.replace('@ui/card', 'cards/card'));
  const file = path.join(f.root, 'seller', 'app.ts');
  let unreadable = false;
  const host = new NodeSemanticRuntimeProjectInputHost({
    readFile: () => undefined,
    fileExists: name => unreadable && path.resolve(name) === file ? true : undefined,
  });
  const runtime = await createSemanticRuntime({
    workspaceRoot: f.root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  try {
    const request = f.query('card.html', template, 'code', 'sku');
    expect(await runtime.answerAppQuery(request)).toMatchObject(refused);
    unreadable = true;
    expect(await runtime.answerAppQuery(request)).toMatchObject({
      coverage: 'open', value: { reason: 'incomplete-template-coverage', edits: [] },
    });
    unreadable = false;
    f.save('seller/app.ts', app);
    expect(await runtime.answerAppQuery(request)).toMatchObject({ value: { status: 'available' } });
  } finally { runtime.retireWorkspaceIncarnation(); f.dispose(); }
}, 60_000);

test('a peer-only member read blocks native delegation without claiming an unrelated member of the same model', async () => {
  const f = fixture();
  const fields = model.replace('code: string', 'code: string; sku: string');
  f.save('buyer/quote.ts', fields);
  f.save('buyer/card.html', '<b>Preview</b>');
  f.save('seller/app.ts', app.replace('@model/quote', '../buyer/quote').replace('active!:', "sku = 'sample'; active!:"));
  f.save('seller/card.ts', card.replace('@model/quote', '../buyer/quote'));
  f.save('seller/app.html', parent + '<span>${sku}</span>');
  let cancel = false;
  const stop = new Error('cancel during peer evidence validation');
  const host = new NodeSemanticRuntimeProjectInputHost({
    readFile(name) {
      if (cancel && path.resolve(name) === path.join(f.root, 'seller', 'card.html')) throw stop;
      return undefined;
    },
    fileExists: () => undefined,
  });
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: f.root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  const request = (member: string) => f.query('quote.ts', fields, member, 'identifier');
  const local = { value: { reason: 'no-aurelia-references', edits: [] } };
  try {
    const first = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(request('code')));
    const adjacent = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(request('sku')));
    try {
      expect(first.value).toMatchObject(refused);
      expect(adjacent.value).toMatchObject(local);
      cancel = true;
      await expect(session.run(context => context.tryAbsorbReceipt(adjacent.receipt))).rejects.toBe(stop);
      cancel = false;
      expect(await session.run(context => context.tryAbsorbReceipt(adjacent.receipt))).toBe(true);
      f.save('seller/card.html', template.replace('code', 'sku'));
      expect(await session.run(context => context.tryAbsorbReceipt(first.receipt))).toBe(false);
      expect(await session.run(context => context.tryAbsorbReceipt(adjacent.receipt))).toBe(false);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(request('sku')))).toMatchObject(refused);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(request('code')))).toMatchObject(local);
      f.save('seller/card.html', template);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(request('code')))).toMatchObject(refused);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(request('sku')))).toMatchObject(local);
      expect(session.tryAnalysisCacheOverview({}, answer => answer.value)).toMatchObject({ cachedAppCount: 1, typeSystemProjectCount: 1 });
    } finally { cancel = false; first.receipt.dispose(); adjacent.receipt.dispose(); }
    expect(await session.run(context => context.tryAbsorbReceipt(adjacent.receipt))).toBe(false);
  } finally { await session.dispose(); f.dispose(); }
}, 90_000);
