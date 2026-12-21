import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../src/index.js';
import { describeAddress } from '../src/api/source-reference.js';
import { ObservationProductDetails } from '../src/observation/product-details.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const filePath = 'src/my-app.html';
const select = (source: string, items: string, binding = 'value', field = 'size', extra = '') =>
  `<select value.bind="${source}">${extra}<option repeat.for="size of ${items}" ${binding}.bind="${field}">\${size}</option></select>`;

async function fixture(fields: string, html: string, converter = false) {
  const overlay = new MutableProjectSourceOverlay();
  const writeModel = (body: string) => overlay.write(path.join(root, 'src/my-app.ts'), `
    import { customElement, valueConverter } from 'aurelia';
    import template from './my-app.html';
    ${converter ? `@valueConverter('asNumber') class AsNumber {
      toView(value: number) { return String(value); }
      fromView(value: string) { return Number(value); }
    }` : ''}
    @customElement({ name: 'my-app', template, dependencies: [${converter ? 'AsNumber' : ''}] })
    export class MyApp { ${body} }`);
  const writeView = (view: string) => overlay.write(path.join(root, filePath), view);
  writeModel(fields);
  writeView(html);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  return {
    runtime, writeModel, writeView,
    async read() {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const flows = app.bindingDataFlows({ size: 256 }).value.rows;
      const diagnostics = app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath }, page: { size: 100 } }).value.rows;
      return {
        app, flows, diagnostics,
        selectFlow(name: string) {
          const matches = flows.filter(row => row.sourceName === name && row.valueChannelKind === 'select-single-option-value');
          expect(matches, name).toHaveLength(1);
          return matches[0]!;
        },
      };
    },
  };
}

test('a writable select reports string writeback through either repeat source, including edits and undo', async () => {
  const fields = 'pageSize = 5; sizes = [5, 10, 20];';
  const literal = select('pageSize', '[5, 10, 20]');
  const property = select('pageSize', 'sizes');
  const f = await fixture(fields, literal);
  try {
    for (const html of [literal, property, literal]) {
      f.writeView(html);
      const { app, diagnostics, selectFlow } = await f.read();
      expect(selectFlow('pageSize')).toMatchObject({
        sourceType: 'number', sourceToTargetAssignable: true,
        targetToSourceAssignable: false,
        sourceAssignmentReasonKinds: ['target-to-source-type-mismatch'],
      });
      expect(selectFlow('pageSize').targetToSourceValueType).toBe(html === literal ? "'5' | '10' | '20'" : 'string');
      const writes = diagnostics.filter(d => d.diagnosticKind === 'binding-source-assignment-strictness');
      expect(diagnostics).toEqual(writes);
      expect(writes).toMatchObject([{
        severity: 'warning',
        source: { path: filePath, start: html.indexOf('pageSize'), end: html.indexOf('pageSize') + 8 },
      }]);
      const at = await f.runtime.templateCursorInfo({ cursor: { filePath, line: 0, character: html.indexOf('pageSize') + 2 } });
      expect(at.value.diagnostics.map(d => d.diagnosticKind)).toContain('binding-source-assignment-strictness');
      f.writeView(html.replace('value.bind="size"', 'model.bind="size"'));
      const repair = await f.read();
      expect(app.isCurrent()).toBe(false);
      expect(repair.selectFlow('pageSize')).toMatchObject({ targetToSourceAssignable: true, sourceAssignmentReasonKinds: [] });
      expect(repair.diagnostics).toEqual([]);
    }
    f.writeView(literal);
    f.writeModel("pageSize = '5'; sizes = [5, 10, 20];");
    const text = await f.read();
    expect(text.selectFlow('pageSize').targetToSourceAssignable).toBe(true);
    expect(text.diagnostics).toEqual([]);
    f.writeModel(fields);
    const restored = await f.read();
    expect(text.app.isCurrent()).toBe(false);
    expect(restored.selectFlow('pageSize').targetToSourceAssignable).toBe(false);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a rendered repeat wrapper contributes option bindings but an inert template does not', async () => {
  const wrapped = '<template repeat.for="size of [5,10]"><option value.bind="size">\${size}</option></template>';
  const markup = [
    '<select value.bind="bad">'+wrapped+'</select>',
    '<select value.bind="ok"><optgroup>'+wrapped.replace('value.bind', 'model.bind')+'</optgroup></select>',
    '<select value.bind="inert"><option model.bind="5">Five</option><template><option value="skip"></option></template></select>',
    '<select value.bind="label">'+wrapped.replace(' value.bind="size"','')+'</select>',
    '<select value.bind="all"><option model.bind="5">Five</option>'+wrapped+'</select>',
  ].join('\n');
  const f = await fixture('bad=5; ok=5; inert=5; label=5; all=5;', markup);
  try {
    const { diagnostics, selectFlow } = await f.read();
    expect(selectFlow('bad').targetToSourceAssignable).toBe(false);
    expect(selectFlow('ok').targetToSourceAssignable).toBe(true);
    expect(selectFlow('inert')).toMatchObject({targetToSourceValueType:'5',targetToSourceAssignable:true});
    expect(selectFlow('label')).toMatchObject({targetToSourceValueType:'string',targetToSourceAssignable:false});
    expect(selectFlow('all').targetToSourceAssignable).toBe(false);
    expect(diagnostics.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness')
      .map(row => markup.slice(row.source!.start!,row.source!.end!)).sort()).toEqual(['all','bad','label']);
    f.writeView(markup.replace(wrapped, wrapped.replace('value.bind','model.bind')));
    const repaired = await f.read();
    expect(repaired.selectFlow('bad').targetToSourceAssignable).toBe(true);
    expect(repaired.selectFlow('all').targetToSourceAssignable).toBe(false);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('a reverse-only option binding does not supply the receiving field as its model', async () => {
  const html = [
    '<select value.bind="choice"><option model.from-view="id">Five</option></select>',
    '<select value.bind="other"><option value.from-view="label">Five</option></select>',
    '<select value.bind="ordinary"><option model.one-time="number">Five</option></select>',
    '<select value.bind="disputed"><option model.bind="another & fromView">Five</option></select>',
  ].join('\n');
  const f = await fixture(`choice=5; other:'Five'='Five'; ordinary=5; disputed=5; id=5; label=''; number=5; another=5;`,html);
  try {
    const { selectFlow } = await f.read();
    expect(selectFlow('choice')).toMatchObject({targetToSourceAssignable:null,openReason:expect.any(String)});
    expect(selectFlow('other')).toMatchObject({targetToSourceValueType:"'Five'",targetToSourceAssignable:true});
    expect(selectFlow('ordinary')).toMatchObject({targetToSourceValueType:'number',targetToSourceAssignable:true});
    expect(selectFlow('disputed')).toMatchObject({targetToSourceAssignable:null,openReason:expect.any(String)});
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('only an assigned model property overrides the option value or rendered label', async () => {
  const examples = [
    ['bare', '<option model="5">Six</option>', "'Six'", false],
    ['label', '<option model="6">5</option>', "'5'", true],
    ['attr', '<option model="6" value="5">Six</option>', "'5'", true],
    ['reversed', '<option value="5" model="6">Six</option>', "'5'", true],
    ['encoded', '<option value="&#53;">Six</option>', "'5'", true],
    ['decoded', '<option>  &#53;\t\n pairs  </option>', "'5 pairs'", true],
    ['numeric', '<option model.bind="6" value="5">Six</option>', '6', false],
    ['quoted', `<option model.bind="'5'">Six</option>`, "'5'", true],
    ['both', '<option value.bind="name" model.bind="id">Six</option>', 'number', true],
    ['interpolated', '<option model="${id}" value="6">Six</option>', 'string', false],
    ['dynamic', '<option value="${id}">Six</option>', 'string', false],
    ['text', '<option repeat.for="id of [5,10]">${id}</option>', 'string', false],
    ['explicit', '<option value="5">${id}</option>', "'5'", true],
  ] as const;
  const html = examples.map(([field, option]) => `<select value.bind="${field}">${option}</select>`).join('\n');
  const f = await fixture(`bare:'5'='5'; label:'5'='5'; attr:'5'='5'; reversed:'5'='5'; encoded:'5'='5'; decoded:'5 pairs'='5 pairs';
    numeric:'5'='5'; quoted:'5'='5'; both=5; interpolated=5; dynamic=5; text=5; explicit:'5'='5'; name='Six'; id=5;`,html);
  try {
    const { diagnostics, selectFlow } = await f.read();
    for (const [field, option, type, assignable] of examples) {
      expect(selectFlow(field),option).toMatchObject({targetToSourceValueType:type,targetToSourceAssignable:assignable});
    }
    expect(diagnostics.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness')
      .map(row => html.slice(row.source!.start!,row.source!.end!)).sort()).toEqual(['bare','dynamic','interpolated','numeric','text']);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('finite option values convert as a whole domain, never as a literal subset of a wider list', async () => {
  const html = [
    select('fits', '[5,10]'),
    select('tuple', 'digits'),
    select('extra', '[5,10,20]'),
    select('mixed', "[5,'10',true]"),
    select('partial', '[5, wider]'),
    select('either', "[5, '5']"),
    select('wrong', '[5,10]', 'model'),
  ].join('\n');
  const f = await fixture(`
    digits = [5,10] as const; fits:'5'|'10'='5'; tuple:'5'|'10'='5'; extra:'5'|'10'='5';
    mixed:'5'|'10'|'true'='5'; wider=10; partial:'5'='5'; either:'5'='5'; wrong:'5'|'10'='5';`, html);
  try {
    const { diagnostics, selectFlow } = await f.read();
    for (const name of ['fits', 'tuple', 'mixed', 'either']) {
      expect(selectFlow(name).targetToSourceAssignable, name).toBe(true);
    }
    expect(selectFlow('either').targetToSourceValueType).toBe("'5'");
    expect(selectFlow('partial').targetToSourceValueType).toBe('string');
    expect(diagnostics.map(row => html.slice(row.source!.start!,row.source!.end!)).sort()).toEqual(['extra','partial','wrong']);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('only the direct option binding selected for a scalar or collection can explain its contribution', async () => {
  const lines = [
    select('pageSize', '[5,10]'),
    '<select value.bind="code"><optgroup><option value.bind="label" model.bind="choice.id"></option></optgroup></select>',
    select('mixed', '[5,10]', 'model', 'size', '<option value="">All</option>'),
    '<select value.bind="plain"><option value="5">Five</option></select>',
    '<select value.bind="implicit"><option value.bind>Choice</option></select>',
    '<select value.bind="format"><option value.bind="pageSize | asNumber">Five</option></select>',
    '<select value.bind="reverse"><option value.from-view="label">Five</option></select>',
    '<select multiple value.bind="many"><option value.bind="pageSize">Five</option></select>',
  ];
  const html = lines.join('\r\n');
  const f = await fixture(`pageSize=5; code=''; choice={id:5}; mixed=5; plain=5; value=5;
    label=''; implicit=5; format=5; reverse=5; many:number[]=[];`, html, true);
  try {
    const store = f.runtime.workspace.store;
    const { app } = await f.read();
    const options = app.bindingValueChannels({size:128},'handles').value.rows
      .filter(row => row.channelKind.startsWith('select-'))
      .map(row => {
        const channel = store.readProductDetail(
          ObservationProductDetails.RuntimeBindingValueChannel, row.handles!.valueChannelProductHandle);
        const origin = channel!.soleOptionBinding;
        const source = origin && describeAddress(store, origin.expressionSourceAddressHandle);
        return [row.source!.start!, origin?.target, source?.path, source?.start, source?.end] as const;
      }).sort(([a],[b]) => a - b);
    expect(options).toHaveLength(lines.length);
    expect(options.map(row => row.slice(1))).toEqual([
      ['value',filePath,html.indexOf('"size"')+1,html.indexOf('"size"')+5],
      ['model',filePath,html.indexOf('choice.id'),html.indexOf('choice.id')+9],
      ...lines.slice(2,-1).map(() => [undefined,undefined,undefined,undefined]),
      ['value',filePath,html.lastIndexOf('pageSize'),html.lastIndexOf('pageSize')+8],
    ]);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('native option value accepts primitive writes independently of the select direction and converter', async () => {
  const html = [
    select('oneWay', '[5,10]').replace('value.bind="oneWay"', 'value.to-view="oneWay"'),
    select('writeOnly', '[5,10]').replace('value.bind="writeOnly"', 'value.from-view="writeOnly"'),
    select('converted | asNumber', '[5,10]'),
    select('plain', '[5,10]'),
    select('ok', '[5,10]', 'model'),
    '<select value.bind="text"><option value.bind="flag">Entry</option></select>',
    '<select multiple value.bind="numbers"><option repeat.for="id of [5,10]" value.bind="id"></option></select>',
    '<select multiple value.bind="numeric"><option repeat.for="id of [5,10]" model.bind="id"></option></select>',
  ].join('\n');
  const fields = `oneWay=5; writeOnly=5; converted=5; plain=5; ok=5; text=''; flag=true;
    numbers: number[]=[]; numeric: number[]=[];`;
  const f = await fixture(fields, html, true);
  try {
    const { diagnostics, flows, selectFlow } = await f.read();
    expect(selectFlow('oneWay')).toMatchObject({sourceToTargetAssignable: true, targetToSourceAssignable: null});
    expect(selectFlow('writeOnly')).toMatchObject({sourceToTargetAssignable: null, targetToSourceAssignable: false});
    expect(selectFlow('converted')).toMatchObject({targetToSourceAssignable: true, targetToSourceValueType: 'number'});
    expect(selectFlow('text').targetToSourceAssignable).toBe(true);
    const writes = flows.filter(row => row.valueChannelKind === 'raw-property' && row.targetProperty === 'value');
    expect(writes).toHaveLength(6);
    for (const write of writes) expect(write).toMatchObject({sourceToTargetAssignable: true, targetPropertyType:'string'});
    expect(flows.find(row => row.sourceName === 'numbers')).toMatchObject({targetToSourceAssignable:false,sourceAssignmentKind:null});
    expect(flows.find(row => row.sourceName === 'numeric')).toMatchObject({targetToSourceAssignable:true,sourceAssignmentKind:null});
    expect(diagnostics.map(row => html.slice(row.source!.start!,row.source!.end!)).sort()).toEqual(['numbers','plain','writeOnly']);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('repeated models use the whole literal union, including projected fields, not just its display or first item', async () => {
  const html = [
    select('fits', '[5, 10]', 'model'),
    select('extra', '[5, 10, 20]', 'model'),
    select('strings', "['5', '10']"),
    select('textExtra', "['5', '10', '20']"),
    select('mixed', "[5, '10']", 'model'),
    select('mixedWrong', "[5, '10']", 'model'),
    select('placeholder', '[5, 10]', 'model', 'size', '<option value="">All</option>'),
    select('nullable', '[5, 10]', 'model', 'size', '<option model.bind="null">All</option>'),
    select('record', '[{id:5},{id:10}]', 'model', 'size.id'),
    select('wrongField', '[{id:5},{id:10}]', 'model', 'size.id'),
    select('open', '[5, notHere]', 'model'),
    select('empty', '[]'),
  ].join('\n');
  const f = await fixture(`
    fits: 5 | 10 = 5; extra: 5 | 10 = 5; strings: '5' | '10' = '5'; textExtra: '5' | '10' = '5';
    mixed: number | string = 5; mixedWrong = 5; placeholder = 5; nullable: number | null = null;
    record = 5; wrongField = ''; open = ''; empty = 5;`, html);
  try {
    const { diagnostics, selectFlow } = await f.read();
    const incompatible = ['extra', 'textExtra', 'mixedWrong', 'placeholder', 'wrongField'];
    for (const name of incompatible) expect(selectFlow(name).targetToSourceAssignable, name).toBe(false);
    for (const name of ['fits', 'strings', 'mixed', 'nullable', 'record']) {
      expect(selectFlow(name).targetToSourceAssignable, name).toBe(true);
    }
    for (const name of ['open', 'empty']) expect(selectFlow(name).targetToSourceAssignable, name).toBeNull();
    const writes = diagnostics.filter(d => d.diagnosticKind === 'binding-source-assignment-strictness');
    expect(writes.map(row => html.slice(row.source!.start!, row.source!.end!)).sort()).toEqual(incompatible.sort());
    expect(diagnostics.some(d => d.diagnosticKind === 'missing-expression-member'
      && html.slice(d.source!.start!, d.source!.end!) === 'notHere')).toBe(true);
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 30_000);
