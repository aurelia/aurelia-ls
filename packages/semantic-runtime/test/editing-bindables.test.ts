import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const card = 'src/product-card.ts';
const app = 'src/app.html';
const control = 'src/display-hint.ts';

async function fixture(workspaceRoot = root) {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const read = (file: string) => overlay.readFile(path.join(workspaceRoot, file)) ?? readFileSync(path.join(workspaceRoot, file), 'utf8');
  const write = (file: string, value: string) => overlay.write(path.join(workspaceRoot, file), value);
  const cursor = (file: string, needle: string) => {
    const text = read(file);
    const start = text.indexOf(needle);
    expect(start, needle).toBeGreaterThanOrEqual(0);
    const lines = text.slice(0, start + 1).split('\n');
    return { filePath: path.join(workspaceRoot, file), line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const plan = (file: string, token: string, newName?: string) => runtime.answerAppQuery({
    kind: file.endsWith('.ts') ? 'template-rename-from-typescript' : 'template-rename',
    cursor: cursor(file, token), newName, inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation',
    includeAuthoringTemplates: true, appRetention: 'retain-app',
  });
  const inspect = (file: string, token: string) => runtime.answerAppQuery({
    kind: 'template-cursor-info', cursor: cursor(file, token), inquiryProfile: 'lsp-cursor',
    includeAuthoringTemplates: true, appRetention: 'retain-app',
  });
  const edits = async (file: string, token: string, newName: string) => {
    const result = await plan(file, token, newName);
    expect(result, result.summary).toMatchObject({ result: 'answered', coverage: 'complete', value: { status: 'available' } });
    return (result.value as SemanticTemplateRenameResult).edits;
  };
  const references = (file: string, token: string) => runtime.answerAppQuery({
    kind: 'template-references', cursor: cursor(file, token), inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
  });
  return { read, write, plan, inspect, edits, references, dispose: () => runtime.retireWorkspaceIncarnation() };
}

const refused = { value: { status: 'not-available', edits: [] } };
const conflict = { value: { ...refused.value, reason: 'name-conflict' } };

test('a public alias is the same editable family from an authored TS literal or its exact template usage', async () => {
  const f = await fixture();
  try {
    const original = f.read(card), html = f.read(app);
    const prepare = await f.plan(card, 'display-label');
    expect(prepare.value).toMatchObject({
      status: 'available', placeholder: 'display-label', edits: [], activeSource: {
        path: card, start: original.indexOf('display-label'), end: original.indexOf('display-label') + 13,
      },
    });
    const references = await f.references(card, 'display-label');
    expect(references.value).toMatchObject({
      origin: 'typescript-resource', rows: [{ source: { path: app, start: html.indexOf('display-label') }, targetSource: { path: card } }],
    });
    expect(await f.plan(card, 'display-label', 'title')).toMatchObject(conflict);
    expect(await f.plan(card, 'display-label', 'MixedCase')).toMatchObject({ value: { status: 'invalid-name', edits: [] } });
    const fromScript = await f.edits(card, 'display-label', 'public-label');
    const fromView = await f.edits(app, 'display-label.bind', 'public-label');
    expect(fromScript).toEqual(fromView);
    expect(fromScript).toHaveLength(2);
    for (const edit of fromScript) {
      const { path: file, start, end } = edit.source!;
      const text = f.read(file!);
      expect(text.slice(start!, end!)).toBe('display-label');
      f.write(file!, text.slice(0, start!) + edit.newText + text.slice(end!));
    }
    expect(receipt(references)!.isCurrent()).toBe(false);
    expect((await f.inspect(app, 'public-label.bind')).value).toMatchObject({
      selectedBindable: { name: 'labelText', attribute: 'public-label' },
    });
    expect(f.read(app)).toContain('display-hint="display-label.bind:');
    expect(f.read(card)).toContain("labelText = ''");
    f.write(card, original);
    f.write(app, html);
    expect(await f.edits(card, 'display-label', 'public-label')).toEqual(fromScript);
    const custom = await f.edits(control, 'display-label', 'hint-caption');
    expect(custom.filter(row => row.source?.path === app)).toMatchObject([
      { source: { start: html.lastIndexOf('display-label') } },
    ]);
  } finally { f.dispose(); }
}, 90_000);

test('a matching string is not an alias declaration when the public option is computed', async () => {
  const f = await fixture();
  try {
    const original = f.read(card);
    for (const expression of ['fromName', "'display-' + 'label'", "true ? 'display-label' : 'alias'"]) {
      f.write(card, "const fromName = 'display-label';\n" + original.replace("'display-label'", expression));
      expect(await f.plan(card, 'display-label', 'new-label')).toMatchObject(refused);
      expect(await f.plan(app, 'display-label.bind', 'new-label')).toMatchObject(refused);
      expect(await f.edits(card, 'labelText', 'headlineText')).toHaveLength(2);
    }
  } finally { f.dispose(); }
}, 60_000);

test('public destination checks follow the selected component, not spelling in an unrelated scope', async () => {
  const f = await fixture();
  try {
    const ts = await f.plan(card, 'labelText', 'headlineText');
    const template = await f.plan('src/product-card.html', 'labelText', 'headlineText');
    const aliases = (ts.value as SemanticTemplateRenameResult).preservedAliases;
    expect(aliases).toMatchObject({ total: 1, rows: [{ name: 'display-label' }] });
    // The TS and template carriers differ, but both must select the same authored declaration.
    const tsAlias = aliases!.rows[0]!;
    const { path: file, start, end, sourceWorkspaceKey } = tsAlias.targetSource!;
    expect((template.value as SemanticTemplateRenameResult).preservedAliases).toMatchObject({
      total: 1, rows: [{ ...tsAlias, targetSource: { path: file, start, end, sourceWorkspaceKey } }],
    });
    const aliasOnly = await f.plan(app, 'display-label.bind', 'external-label');
    expect(aliasOnly.value).toMatchObject({ status: 'available' });
    expect((aliasOnly.value as SemanticTemplateRenameResult).preservedAliases).toBeUndefined();
    for (const [file, token, name] of [
      [card, 'title', 'displayLabel'], [app, 'title.bind', 'accentTone'],
      [app, 'display-label.bind', 'title'], [app, 'display-label.bind', 'accent-tone'],
    ] as const) {
      expect(await f.plan(file, token, name), name).toMatchObject(conflict);
    }
    // The local display-hint custom attribute on the section is unaffected.
    const initial = await f.plan(card, 'title', 'displayHint');
    expect(initial.value).toMatchObject({ status: 'available' });
    const markup = f.read(app);
    f.write(app, markup + '<product-card display-hint.bind="aliasLabel"></product-card>');
    expect(receipt(initial)!.isCurrent()).toBe(false);
    // This other instance would switch from a custom attribute to the newly named bindable.
    const captured = await f.plan(card, 'title', 'displayHint');
    expect(captured).toMatchObject(conflict);
    expect(captured.summary).toContain('product-card');
    expect(await f.plan(app, 'display-label.bind', 'display-hint')).toMatchObject(conflict);
    f.write(app, markup + '<product-card display-hint.attr="aliasLabel"></product-card>');
    expect((await f.plan(card, 'title', 'displayHint')).value).toMatchObject({ status: 'available' });
    f.write(app, markup);
    expect((await f.plan(card, 'title', 'displayHint')).value).toEqual(initial.value);
  } finally { f.dispose(); }
}, 90_000);

test('the compiled duplicate public attribute selects its last definition; edits do not rely on that ordering', async () => {
  const f = await fixture();
  try {
    const original = f.read(card);
    const change = "@bindable({ attribute: 'display-label' }) badge = '';";
    for (const later of [true, false]) {
      const source = later ? original.replace("  @bindable({ attribute: 'accent-tone'", change + "\n  @bindable({ attribute: 'accent-tone'")
        : original.replace('@bindable title', change + '\n  @bindable title');
      f.write(card, source);
      expect((await f.inspect(app, 'display-label.bind')).value).toMatchObject({
        selectedBindable: { name: later ? 'badge' : 'labelText' },
      });
      expect(await f.plan(app, 'display-label.bind', 'other-name')).toMatchObject(conflict);
    }
  } finally { f.dispose(); }
}, 60_000);

test('renaming an attribute cannot silently rename its implicit source expression', async () => {
  const f = await fixture();
  try {
    f.write('src/app.ts', f.read('src/app.ts').replace('  titleText', "  title = 'one'; headline = 'decoy';\n  titleText"));
    const original = f.read(app);
    for (const empty of ['', '=""']) {
      f.write(app, original.replace('title.bind="titleText"', 'title.bind' + empty)
        .replace('display-label.bind="aliasLabel"', 'display-label.bind' + empty));
      expect(await f.plan(card, 'title', 'headline')).toMatchObject(refused);
      expect(await f.plan(app, 'display-label.bind', 'new-label')).toMatchObject(refused);
      expect(await f.edits(card, 'labelText', 'headlineText')).toHaveLength(2);
    }
    f.write(app, original.replace('title.bind="titleText"', 'title.bind="title"'));
    expect((await f.edits(card, 'title', 'headline')).filter(edit => edit.source?.path === app))
      .toMatchObject([{ oldText: 'title', newText: 'headline' }]);
  } finally { f.dispose(); }
}, 60_000);

test('a custom attribute primary requires an editable literal; the outer resource token never follows the member', async () => {
  const f = await fixture();
  try {
    const original = f.read(control);
    f.write(app, f.read(app) + '<section display-hint.bind="accentTone"></section>');
    const config = (value: string) => original.replace("name: 'display-hint'", `name: 'display-hint', defaultProperty: ${value}`);
    f.write(control, config("'tone'"));
    const primary = await f.plan(control, 'tone =', 'hue');
    expect(primary.value).toMatchObject({ status: 'available', edits: [
      { editKind: 'bindable-attribute', oldText: 'tone', newText: 'hue' },
      { editKind: 'bindable-property-declaration', oldText: 'tone', newText: 'hue' },
      { editKind: 'typescript-reference', oldText: 'tone', newText: 'hue' },
    ] });
    for (const source of [
      config("'to' + 'ne'"), "const primary = 'tone';\n" + config('primary'),
      config("true ? 'tone' : 'labelText'"), "declare function choose(): string;\n" + config('choose()'),
      config("'tone'").replace("defaultProperty: 'tone'", "...{defaultProperty:'tone'}"),
    ]) {
      f.write(control, source);
      expect(receipt(primary)!.isCurrent()).toBe(false);
      expect(await f.plan(control, 'tone =', 'hue')).toMatchObject(refused);
      expect(await f.plan(app, 'tone.bind: accentTone', 'hue')).toMatchObject(refused);
    }
    f.write(control, original);
    expect(await f.plan(control, 'tone =', 'value')).toMatchObject(conflict);
    expect((await f.edits(control, 'tone =', 'hue')).filter(row => row.source?.path === app)).toMatchObject([
      { oldText: 'tone', newText: 'hue' },
    ]);
  } finally { f.dispose(); }
}, 60_000);

test('DisplayHint primary rename updates all five authored targets, including defaultProperty, then restores', async () => {
  const f = await fixture(path.resolve(import.meta.dirname, '../fixtures/pressure/bindable-contracts-lab'));
  const view = 'src/bindable-lab-app.html';
  const before = new Map([control, view].map(file => [file, f.read(file)]));
  try {
    const edits = await f.edits(view, 'message.bind:', 'content');
    const tsEdits = await f.edits(control, 'message =', 'content');
    const positions = (rows: typeof edits) => rows.map(row => [row.source?.path, row.source?.start, row.source?.end, row.editKind]);
    expect(positions(edits)).toEqual([
      [view, 510, 517, 'bindable-attribute'], [view, 630, 637, 'bindable-attribute'], [view, 699, 706, 'bindable-attribute'],
      [control, 117, 124, 'bindable-property-declaration'], [control, 169, 176, 'typescript-reference'],
    ]);
    expect(positions(tsEdits)).toEqual(positions(edits));
    for (const edit of [...edits].reverse()) {
      const { path: file, start, end } = edit.source!;
      const text = f.read(file!);
      expect(text.slice(start!, end!)).toBe('message');
      expect(edit).toMatchObject({ oldText: 'message', newText: 'content' });
      f.write(file!, text.slice(0, start!) + edit.newText + text.slice(end!));
    }
    expect(f.read(view).match(/display-hint\.bind=/gu)).toHaveLength(2);
    for (const token of ['content.bind:', 'display-hint.bind=']) {
      expect((await f.inspect(view, token)).value).toMatchObject({ selectedBindable: { name: 'content' } });
    }
    for (const [file, text] of before) f.write(file, text);
    expect(await f.edits(view, 'message.bind:', 'content')).toEqual(edits);
  } finally { f.dispose(); }
}, 90_000);
