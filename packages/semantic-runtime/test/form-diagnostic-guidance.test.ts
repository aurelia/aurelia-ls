import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const filePath = 'src/my-app.html';
const template = path.join(root, filePath);

test('describes the selected value, not the DOM property or an arbitrary option', async () => {
  const markup = [
    '<select value.bind="priority"><option value="">All</option><option model.bind="2">Two</option></select>',
    '<select value.bind="pageSize"><option repeat.for="size of sizes" value.bind="size">Size</option></select>',
    '<select value.bind="pageSize | digits"><option repeat.for="size of sizes" value.bind="size">Size</option></select>',
    '<select value.bind="priority | number"><option value="1">One</option></select>',
    '<select value.to-view="pageSize"><option value="5">Five</option></select>',
    '<select value.bind="pageSize"><option model.bind="5">Five</option></select>',
    '<select value.bind="pageSize"><option model.bind="text">Five</option></select>',
    '<select value.bind="pageSize"><option model.bind="item">Five</option></select>',
    '<select value.bind="pageSize"><option model="5">Five</option></select>',
    '<select value.bind="pageSize"><option repeat.for="size of [5,10]" value.bind="size">Size</option></select>',
    '<select value.bind="pageSize"><option repeat.for="size of labels" value.bind="size">Size</option></select>',
    '<select value.bind="pageSize"><option model.bind="item.id">Five</option></select>',
  ].join('\r\n');
  const f = await form(markup, `
    @valueConverter('digits') class Digits { toView(n: number) { return String(n); } fromView(s: string) { return Number(s); } }
    @valueConverter('number') class AsNumber { toView(s: string) { return s; } fromView(s: string) { return Number(s); } }
    @customElement({ name: 'my-app', dependencies: [Digits, AsNumber], template })
    export class MyApp { priority = ''; pageSize = 5; sizes = [5, 10]; labels = ['5', '10']; text = '5'; item = { id: 5 }; }`);
  try {
    const { rows } = await f.open();
    const writes = rows.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness');
    const at = (line: number) => writes.find(row => markup.slice(0, row.source!.start!).split('\n').length === line)!;
    expect(writes).toHaveLength(8);
    expect(at(1).summary).toContain("This select can write the number 2 to 'priority', which expects a string.");
    expect(at(1).relatedInformation).toHaveLength(0);
    expect(at(2).summary).toContain("This select can write text to 'pageSize', which expects a number.");
    expect(at(2).summary).toContain('model.bind');
    expect(at(2).severity).toBe('warning');
    const start = markup.indexOf('size">Size');
    expect(at(2).relatedInformation).toMatchObject([{
      message: expect.stringContaining('text'), source: { path: filePath, start, end: start + 4 },
    }]);
    expect(at(4).summary).toMatch(/number.*priority.*string.*fromView/u);
    expect(at(4).summary).not.toContain('model.bind');
    expect(at(4).relatedInformation).toHaveLength(0);
    expect(at(7).summary).toContain('model.bind');
    expect(at(7).summary).not.toContain('Use model.bind');
    expect(at(7).relatedInformation).toMatchObject([{ message: expect.stringContaining('model value') }]);
    expect(at(8).summary).toContain('Check that model.bind supplies a number.');
    expect(at(8).summary).not.toMatch(/text|string/u);
    expect(at(9).summary).toMatch(/text.*model\.bind.*not a plain model/u);
    expect(at(9).relatedInformation).toHaveLength(0);
    expect(at(10).summary).toEqual(at(2).summary);
    expect(at(11).summary).toMatch(/If .*numeric.*model\.bind.*convert the text/u);
    expect(at(12)).toBeUndefined();
    const cursor = await f.runtime.templateCursorInfo({ cursor: { filePath, line: 1, character: 22 } });
    expect(cursor.value.diagnostics).toMatchObject([{ summary: at(2).summary }]);
    for (const row of writes) expect(row.summary).not.toMatch(/astAssign|TypeChecker|observer|target-to-source/u);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('keeps form write problems distinct from reading a value into a component', async () => {
  const markup = [
    '<input type="number" value.bind="count">',
    '<input type="checkbox" checked.bind="text">',
    '<input type="radio" checked.bind="text" model.bind="2">',
    '<input value.bind="readonlyText">',
    '<input value.bind="fullName">',
    '<input value.bind="getName()">',
    '<input value.bind="missing">',
    '<input value.bind="$host">',
    '<other-card amount.bind="text"></other-card>',
    '<input type="number" value.to-view="count">',
    '<input type="number" value.from-view="count">',
    '<select multiple value.bind="count"><option value="1">One</option></select>',
    '<select multiple value.bind="multiple"><option value="2">Two</option></select>',
    '<input type="checkbox" checked.bind="roles" model.bind="2">',
  ].join('\n');
  const f = await form(markup, `
    @customElement({ name: 'other-card', template: '' }) class Other { @bindable amount = 0; }
    @customElement({ name: 'my-app', dependencies: [Other], template })
    export class MyApp { text = ''; readonly readonlyText: string = ''; count = 5; get fullName(){return 'Ann'} getName(){return 'Ann'}
      multiple: number[] = []; roles: string[] = []; }`);
  try {
    const { rows } = await f.open();
    const warnings = rows.filter(row => row.diagnosticKind.startsWith('binding-source-') || row.diagnosticKind.startsWith('binding-target-'));
    const at = (line: number) => warnings.find(row => markup.slice(0, row.source!.start!).split('\n').length === line);
    expect(at(1)?.summary).toMatch(/input.*text.*count.*number/u);
    expect(at(2)?.summary).toMatch(/checkbox.*boolean.*text/u);
    expect(at(3)?.summary).toMatch(/radio.*number.*text/u);
    expect(at(4)?.summary).toMatch(/readonlyText.*read.only|readonlyText.*readonly/iu);
    expect(at(5)?.summary).toMatch(/fullName.*setter/u);
    expect(at(6)?.summary).toMatch(/getName\(\).*property/u);
    expect(at(7)?.summary).toContain('missing');
    expect(at(8)).toMatchObject({ frameworkErrorCode: 'AUR0106', severity: 'error', summary: expect.stringContaining('$host') });
    expect(at(9)?.summary).toMatch(/text.*string.*amount.*number/u);
    expect(at(10)).toBeUndefined();
    expect(at(11)?.summary).toEqual(at(1)?.summary);
    expect(at(12)?.summary).toMatch(/multiple.*array/iu);
    expect(at(13)?.summary).toMatch(/option values.*'2'.*items.*multiple.*number\[\]/iu);
    expect(at(14)?.summary).toMatch(/checkbox value.*2.*items.*roles.*string\[\]/iu);
    for (const row of warnings) expect(row.summary).not.toMatch(/astAssign|TypeChecker|observer|target-to-source|CallScope/iu);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 60_000);

async function form(markup: string, model: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), `
    import { bindable, customElement, valueConverter } from 'aurelia';
    import template from './my-app.html';
    ${model}`);
  overlay.write(template, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  return {
    async open(text = markup) {
      overlay.write(template, text);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const rows = app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath }, page: { size: 100 } }).value.rows;
      return { app, rows };
    },
    runtime,
  };
}

test('a previous two-way child can change a later read, not the declared type a form field accepts', async () => {
  const text = '<select value.bind="priority"><option value="1">One</option></select>';
  const flag = '<input type="checkbox" checked.bind="priority">';
  const child = '<other-card value.two-way="priority"></other-card>';
  const markup = [text, flag, child, text, flag].join('\n');
  const f = await form(markup, `
    @customElement({ name: 'other-card', template: '' }) class Other { @bindable value = false; }
    @customElement({ name: 'my-app', dependencies: [Other], template }) export class MyApp { priority = ''; }`);
  try {
    for (const html of [markup, markup.replace(child, ''), markup]) {
      const { app, rows } = await f.open(html);
      const writes = rows.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness');
      const lines = (offset: number) => html.slice(0, offset).split('\n').length;
      expect(writes.map(row => lines(row.source!.start!)).sort()).toEqual(html === markup ? [2, 3, 5] : [2, 5]);
      const last = app.bindingDataFlows({ size: 100 }).value.rows.find(row =>
        row.sourceName === 'priority' && lines(row.source!.start!) === 5);
      expect(last).toMatchObject({
        sourceType: html === markup ? 'boolean' : 'string',
        sourceAssignmentTargetType: 'string', targetToSourceValueType: 'boolean', targetToSourceAssignable: false,
      });
    }
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 60_000);
