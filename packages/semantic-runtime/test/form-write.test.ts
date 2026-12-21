import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateCursorInfoResult,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const view = 'src/my-app.html';
const script = 'src/my-app.ts';

test('the same control text may pass through or feed a real reverse method; never infer invocation from type equality', async () => {
  const scriptText = model.replace('@customElement({', `
    @valueConverter('clock') class Clock { toView(n:number) { return String(n); } }
    @valueConverter('same') class Same { toView(n:number) { return String(n); } fromView<T>(v:T):T{return v;} }
    @valueConverter('open') class Open { toView(n:number) { return String(n); } fromView?: (v:string) => number; }
    @customElement({`).replace('Copy,Minutes','Copy,Minutes,Clock,Same,Open')
    .replace('areas =','direct=5; reminder=5; exact=5; unchecked=5; areas =');
  const html = ['direct','lead | minutes','reminder | clock','exact | same','unchecked | open']
    .map(expression => '<select value.bind="'+expression+'"><option value="5">Five</option></select>').join('\n');
  const f = await fixture(html, scriptText);
  try {
    expect(f.at('direct')).toMatchObject({textWrite:true,mismatch:true,destinationType:'number'});
    expect(f.at('direct')?.fromView).toBeUndefined();
    expect(f.at('lead')).toMatchObject({controlText:true,fromView:'present',writeType:'number',destinationType:'number'});
    expect(f.at('lead')?.mismatch).toBeUndefined();
    expect(f.at('lead')?.textWrite).toBeUndefined();
    const absent = f.at('reminder')!;
    expect(absent).toMatchObject({controlText:true,fromView:'absent',textWrite:true,destinationType:'number',mismatch:true});
    expect(absent.summary).toContain('has no fromView');
    expect(absent.detail).toMatch(/write text.*expects number/);
    expect(absent.fromViewSource).toBeUndefined();
    const warning = () => f.app.appDiagnostics({kind:'app-diagnostics',sourceFile:{filePath:view},page:{size:100}})
      .value.rows.find(row => row.source?.start === html.indexOf('reminder'));
    expect(warning()).toMatchObject({
      summary:expect.stringContaining("This select can write text to 'reminder', which expects a number. 'clock' has no fromView to convert it."),
      suggestion:{summary:expect.stringContaining("'clock' has no fromView")},
    });
    expect(f.at('exact')).toMatchObject({fromView:'present',textWrite:true,mismatch:true});
    expect(f.at('unchecked')).toMatchObject({fromView:'unknown'});
    expect(f.at('unchecked')!.summary).not.toContain('through');
    await f.change(script,scriptText.replace('class Clock {','class Clock { fromView(s:string) {return Number(s);}'));
    const repaired = f.at('reminder')!;
    expect(repaired).toMatchObject({fromView:'present',controlText:true,writeType:'number'});
    expect(repaired.mismatch).toBeUndefined();
    expect(warning()).toBeUndefined();
    await f.change(script,scriptText);
    expect(f.at('reminder')).toEqual(absent);
    expect(warning()?.summary).toContain("'clock' has no fromView");
  } finally { f.dispose(); }
},60_000);


test('a shared cursor has no privileged write even when a member itself was selected', async () => {
  const html = '<input type="checkbox" checked.bind="selected" value="x">';
  const shared = `import {customElement} from 'aurelia'; import template from './my-app.html';
    @customElement({name:'one-field',template}) class Alpha {selected=false;}
    @customElement({name:'list-field',template}) class Beta {selected:string[]=[];}
    @customElement({name:'my-app',template:'<one-field></one-field><list-field></list-field>',dependencies:[Alpha,Beta]})
    export class MyApp {}`;
  const f = await fixture(html, shared);
  try {
    for (const token of ['checked','bind="','selected']) {
      const cursor = f.info(token);
      expect(cursor.sharedOwnerContexts?.map(owner => owner.ownerName).sort()).toEqual(['Alpha','Beta']);
      expect(cursor.formWrite).toBeUndefined();
    }
  } finally { f.dispose(); }
},60_000);

test('withholds off-site and uncertain claims and keeps the selected inline owner', async () => {
  const html = [
    '<input type="checkbox" model.bind="id" matcher.bind="ambiguous" checked.bind="unclear">',
    '<input type="checkbox" checked.bind="broad">',
    '<input type="checkbox" model.bind="id" matcher.bind="ambiguous" checked.bind="flag">',
    '<input type="checkbox" checked.bind="unset | missing">',
    '<my-child checked.two-way="row"></my-child>',
    '<div title.bind="row">${row}</div>',
  ].join('\n');
  const vm = model.replace('areas =', 'row=true; flag=false; unset=true; ambiguous:unknown; unclear=[1]; broad:object=[]; areas =')
    .replace('@customElement({',"@customElement({name:'my-child',bindables:['checked'],template:''}) class Child {checked=false;} @customElement({")
    .replace('Copy,Minutes','Copy,Minutes,Child');
  const f = await fixture(html, vm);
  try {
    expect(f.at('unclear')).toMatchObject({effect:'unknown',matcher:'unknown'});
    expect(f.at('broad')).toMatchObject({effect:'unknown'});
    expect(f.at('flag')).toMatchObject({effect:'assignment',matcher:'unused'});
    expect(f.at('unset')).toMatchObject({effect:'unknown'});
    for (const marker of ['row"', 'title.bind', 'row}', 'missing', 'my-child']) expect(f.at(marker),marker).toBeUndefined();
    const inline = `import {customElement} from 'aurelia';
    @customElement({name:'my-app',template:'<INPUT type="checkbox" checked.bind="enabled">'})
    export class MyApp { enabled=false; }`;
    await f.change(script,inline);
    const selected = f.at('enabled"',2,script);
    expect(selected).toMatchObject({effect:'assignment',expressionSource:{path:script,start:inline.indexOf('enabled"')}});
    expect(f.at('checked.bind',9,script)).toEqual(selected);
    expect(f.at('enabled=false',1,script)).toBeUndefined();
  } finally { f.dispose(); }
},60_000);


test('a sibling controller can leave activation open without changing what the search field writes', async () => {
  const search = '<input value.bind="state.searchText">';
  const html = [
    search, '<input type="checkbox" checked.bind="state.onlyInStock">',
    '<p if.bind="true">No products match ${state.searchText}</p>',
    '<input value.bind="state.searchText & missing">',
    '<input value.bind="state.searchText | missing">',
    '<input value.to-view="state.searchText">',
  ].join('\n');
  const vm = model.replace('managed=true;', "readonly state = {searchText:'', onlyInStock:false}; managed=true;");
  const f = await fixture(html, vm, path.resolve(import.meta.dirname, '../../../fixtures/hello-world'));
  try {
    const text = f.at('searchText');
    expect(text).toMatchObject({
      control:'input', effect:'assignment', direction:'two-way', valueType:'string',
      summary:"Writes text to 'state.searchText'.", expressionSource:{start:html.indexOf('searchText')},
    });
    expect(f.at('value.bind')).toEqual(text);
    expect(f.at('onlyInStock')).toMatchObject({effect:'assignment',control:'checkbox',valueType:'boolean'});
    expect(f.at('searchText}')).toBeUndefined();
    expect(f.at('searchText &')).toMatchObject({effect:'unknown'});
    expect(f.at('searchText |')).toMatchObject({effect:'unknown'});
    expect(f.at('value.to-view')).toMatchObject({effect:'none'});
    await f.change(view,search);
    expect(f.at('searchText')).toEqual(text);
    await f.change(view,html);
    expect(f.at('searchText')).toEqual(text);
  } finally { f.dispose(); }
},60_000);

test('text hints describe the whole transfer without guessing from a union display', async () => {
  const html = [
    '<select value.bind="lead"><option repeat.for="size of [5,10,20]" value.bind="size"></option></select>',
    '<select value.bind="title"><option value=""></option><option model.bind="2"></option></select>',
    '<input value.bind="managed">',
    '<select value.bind="id | minutes | minutes"><option value="5"></option></select>',
  ].join('\n');
  const f = await fixture(html);
  try {
    expect(f.at('lead')).toMatchObject({textWrite:true,controlText:true,destinationType:'number'});
    expect(f.at('title')?.textWrite).toBeUndefined();
    expect(f.at('title')?.controlText).toBeUndefined();
    expect(f.at('managed')).toMatchObject({textWrite:true,destinationType:'boolean'});
    const chain = f.at('id |');
    expect(chain?.converters).toEqual(['minutes','minutes']);
    expect(chain?.converterSource).toBeUndefined();
    expect(chain?.fromViewSource).toBeUndefined();
  } finally { f.dispose(); }
},60_000);


test('the item and the scalar branch have separate types, converter paths and diagnostics', async () => {
  const scriptText = model.replace('@customElement({', `
    @valueConverter('ids') class Ids {
      toView(list:string[]):number[] { return list.map(Number); }
      fromView(list:number[]):string[] { return list.map(String); }
    }
    @valueConverter('pick') class Pick {
      toView(list:number[]):boolean { return list.length > 0; }
      fromView(checked:boolean):number[] { return checked ? [1] : []; }
    }
    @customElement({`).replace('Copy,Minutes','Copy,Minutes,Ids,Pick').replace('areas =',
    "maybe:number[]|null=null; badItems:boolean|number[]=false; labels=['3']; choices=[2]; areas =");
  const html = [
    '<input type="checkbox" checked.bind="maybe" model.bind="id">',
    '<input type="checkbox" checked.bind="dynamic" model.bind="id">',
    '<input type="checkbox" checked.bind="badItems" value="x">',
    '<input type="checkbox" checked.bind="labels | ids" model.bind="id">',
    '<input type="checkbox" checked.bind="choices | pick" model.bind="id">',
    '<label repeat.for="area of areas"><input type="checkbox" checked.bind="copyRows | copy" model.bind="area"></label>',
  ].join('\n');
  const f = await fixture(html, scriptText);
  try {
    const flows = f.app.bindingDataFlows({size:100}).value.rows;
    const flow = (name:string) => flows.find(row => row.sourceName === name && row.targetProperty === 'checked');
    expect(flow('maybe')).toMatchObject({
      targetValueType:'number',targetToSourceValueType:'boolean',sourceToTargetAssignable:true,
      targetToSourceAssignable:false,sourceAssignmentReasonKinds:['target-to-source-type-mismatch'],
    });
    expect(flow('dynamic')).toMatchObject({targetToSourceAssignable:true,targetToSourceValueType:'boolean'});
    expect(flow('badItems')).toMatchObject({targetToSourceAssignable:false,sourceAssignmentReasonKinds:[]});
    for (const field of ['labels','copyRows']) {
      expect(flow(field), field).toMatchObject({
        sourceAssignmentKind:null,targetToSourceAssignable:true,valueConverterWritebackStages:[],
      });
      expect(f.at(field)).toMatchObject({effect:'array-membership',setter:'bypassed'});
    }
    expect(flow('choices')).toMatchObject({
      targetToSourceAssignable:true,targetToSourceValueType:'number[]',valueConverterWritebackStages:[{converterName:'pick'}],
    });
    expect(f.at('choices')).toMatchObject({effect:'assignment',setter:'possible',converters:['pick']});
    const rows = f.app.appDiagnostics({kind:'app-diagnostics',sourceFile:{filePath:view},page:{size:100}}).value.rows;
    const warnings = rows.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness');
    expect(warnings).toMatchObject([{source:{start:html.indexOf('maybe')},summary:expect.stringMatching(/true or false/),
      suggestion:{valueTypeDisplay:'boolean'}}]);
    expect(rows.some(row => row.source?.start === html.indexOf('badItems') && row.summary.includes('items or keys'))).toBe(true);
  } finally { f.dispose(); }
},60_000);


test('the checked supplier is the winning property, not the closest attribute or raw interpolation', async () => {
  const cases = [
    ['first', 'radio', 'model="y" value="x"', "'x'", 'x', undefined],
    ['second', 'radio', 'model.bind="id" value="x"', 'number', 'id', 'id'],
    ['third', 'radio', 'value.bind="id" model="${id}"', 'string', '${id}', undefined],
    ['fourth', 'radio', 'model="y" value="${id}"', 'string', '${id}', undefined],
    ['fifth', 'checkbox', 'model="x"', "'on'", undefined, undefined],
    ['sixth', 'checkbox', 'model="y" value="x"', "'x'", 'x', undefined],
    ['seventh', 'checkbox', 'model.bind="id" value="x"', 'number', 'id', 'id'],
    ['eighth', 'checkbox', 'model="${id}" value.bind="id"', 'string', '${id}', undefined],
    ['ninth', 'checkbox', 'value="&#120;"', "'x'", '&#120;', undefined],
  ] as const;
  const html = cases.map(([field,kind,attrs]) => `<input type="${kind}" ${attrs} checked.bind="${field}">`).join('\n')
    + '\n<input type="checkbox" type.bind="kind" model.bind="id" checked.from-view="changing">'
    + '\n<input type="checkbox" checked.bind="one" checked.two-way="two">'
    + '\n<input type="radio" model.from-view="id" checked.bind="notAssigned">';
  const f = await fixture(html, model.replace('areas =', `first:'x'='x'; second=0; third=''; fourth=''; fifth:string[]=[]; sixth:string[]=[];
    seventh:number[]=[]; eighth:string[]=[]; ninth:string[]=[]; kind='radio'; changing:number[]=[];
    one=false; two=false; notAssigned=5; areas =`));
  try {
    for (const [field,control,,type,value,name] of cases) {
      const row = f.at(field);
      expect(row,field).toMatchObject({control,valueType:type,effect:control==='checkbox'?'array-membership':'assignment'});
      const source = row!.valueSource;
      expect(source ? html.slice(source.start!, source.end!) : undefined, field).toBe(value);
      expect(row?.valueName,field).toBe(name);
    }
    for (const marker of ['changing','one"', 'two"']) expect(f.at(marker),marker).toBeUndefined();
    expect(f.at('notAssigned')?.effect).toBe('unknown');
    const issues = f.app.appDiagnostics({kind:'app-diagnostics',sourceFile:{filePath:view},page:{size:100}}).value.rows;
    expect(issues.filter(issue => issue.diagnosticKind === 'binding-source-assignment-strictness')).toHaveLength(0);
  } finally { f.dispose(); }
},60_000);

const model = `import {customElement, valueConverter} from 'aurelia';
import template from './my-app.html';
interface Area { id: number; }
@valueConverter('copy') class Copy {
  toView(items: Area[]) { return items.slice(); }
  fromView(items: Area[]) { return items; }
}
@valueConverter('minutes') class Minutes {
  toView(n: number) { return String(n); }
  fromView(s: string) { return Number(s); }
}
@customElement({name:'my-app', dependencies:[Copy,Minutes], template})
export class MyApp {
  areas = [{id:1},{id:2}]; saved:Area[] = [{id:1}];
  same(a: Area, b: Area){ return a.id === b.id; }
  get selected() { return this.saved; }
  set selected(items: Area[]) { this.saved = items; }
  private on = false;
  get enabled() { return this.on; }
  set enabled(v:boolean) { this.on = v; }
  managed=true; lead=30; title=''; nested={selected:[1]};
  id=1; tags = new Set<number>(); map = new Map<number, boolean>(); multi:number[]=[];
  radio=1; uncertain:any; dynamic:boolean|number[]=false;
  reverse: number[]=[]; reverseMulti: number[]=[]; copyRows: Area[]=[];
}`;

async function fixture(html:string, vm = model, workspace = root) {
  const overlay = new MutableProjectSourceOverlay();
  const write = (file:string, text:string) => overlay.write(path.join(workspace,file),text);
  write(view,html);
  write(script,vm);
  const runtime = await createSemanticRuntime({
    workspaceRoot: workspace, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const open = () => runtime.openApp({analysisDepth:'binding-observation',includeAuthoringTemplates:true});
  let app = await open();
  return {
    runtime,
    get app() { return app; },
    async change(file:string,text:string) { write(file,text); app = await open(); },
    info(marker:string, skip = 0, filePath = view) {
      const current = overlay.readFile(path.join(workspace,filePath))!;
      const start = current.indexOf(marker);
      if (start < 0) throw new Error('Missing ' + marker);
      const offset = start + skip;
      const lines = current.slice(0,offset).split('\n');
      const cursor = {filePath,line:lines.length-1,character:lines.at(-1)!.length,offset};
      return app.ask({kind:'template-cursor-info',cursor}).value as SemanticTemplateCursorInfoResult;
    },
    at(marker:string, skip = 0, filePath = view) { return this.info(marker,skip,filePath).formWrite; },
    dispose() { runtime.retireWorkspaceIncarnation(); },
  };
}

test('membership, assignment and conversion are scoped to one authored form write', async () => {
  const html = [
    '<label repeat.for="area of areas"><input type="checkbox" model.bind="area" matcher.bind="same" checked.bind="selected"></label>',
    '<input type="checkbox" checked.bind="enabled">',
    '<input type="checkbox" checked.to-view="managed">',
    '<select value.bind="lead | minutes"><option value="30">30 min</option></select>',
    '<p>${selected}</p>',
  ].join('\r\n');
  const f = await fixture(html);
  try {
    const row = f.at('selected');
    expect(row).toMatchObject({
      control:'checkbox',effect:'array-membership',direction:'two-way',setter:'bypassed',matcher:'custom',
      sourceName:'selected',sourceType:'Area[]',converters:[],valueName:'area',matcherName:'same',
      declarationSource:{path:script,start:model.indexOf('set selected')+4},
      getterSource:{path:script,start:model.indexOf('get selected')+4},
      setterSource:{path:script,start:model.indexOf('set selected')+4},
    });
    expect(row!.summary).toMatch(/array returned by 'selected'.*setter/i);
    expect(row!.detail).toMatch(/first match/i);
    expect(row!.detail).toMatch(/getter.*copy/i);
    for (const [source, token] of [[row!.valueSource,'area'],[row!.matcherSource,'same'],
      [row!.expressionSource,'selected'],[row!.bindingSource,'checked.bind']] as const) {
      expect(html.slice(source!.start!,source!.end!)).toBe(token);
    }
    expect(f.at('checked.bind')).toEqual(row);
    expect(f.at('checked.bind',9)).toEqual(row);
    for (const marker of ['model.bind','matcher.bind','same"', 'area"', 'selected}', 'minutes"']) {
      expect(f.at(marker), marker).toBeUndefined();
    }
    expect(f.at('enabled')).toMatchObject({effect:'assignment',matcher:'unused',setter:'possible',valueType:'boolean'});
    expect(f.at('managed')).toMatchObject({effect:'none',direction:'source-to-target',setter:'bypassed'});
    expect(f.at('lead')).toMatchObject({
      control:'select',effect:'assignment',converters:['minutes'],sourceName:'lead',controlText:true,
      converterSource:{path:script,start:model.indexOf('class Minutes')+6},
      fromViewSource:{path:script,start:model.indexOf('fromView(s:')},
      writeType:'number',destinationType:'number',
    });
    expect(f.at('lead')?.textWrite).toBeUndefined();
    expect(f.at('lead')!.detail).toContain('fromView');
    const before = f.app;
    await f.change(view,html.replace('selected"', 'selected | copy"'));
    expect(before.isCurrent()).toBe(false);
    const copy = f.at('selected')!;
    expect(copy).toMatchObject({effect:'array-membership',converters:['copy'],setter:'bypassed'});
    expect(copy.summary).toContain("array after 'copy'");
    expect(copy.summary).toContain("setter for 'selected'");
    expect(copy.detail).toMatch(/copy.*bypasses fromView/i);
    expect(copy.converterSource?.start).toBe(model.indexOf('class Copy')+6);
    expect(copy.fromViewSource).toBeUndefined();
    expect(copy.destinationType).toBeUndefined();
    await f.change(view,html);
    expect(f.at('selected')).toEqual(row);
  } finally { f.dispose(); }
},60_000);

test('the first checkbox write depends on effective direction, not the declared destination', async () => {
  const html = [
    '<input type="checkbox" model.bind="id" checked.from-view="reverse">',
    '<input type="checkbox" checked.bind="managed & toView">',
    '<select multiple value.from-view="reverseMulti"><option model.bind="id"></option></select>',
    '<select multiple value.bind="multi"><option model.bind="id"></option></select>',
    '<input type="radio" model.bind="id" checked.bind="radio">',
    '<input type="checkbox" model.bind="id" checked.bind="tags">',
    '<input type="checkbox" model.bind="id" checked.bind="map">',
    '<input type="checkbox" model.bind="id" checked.bind="dynamic">',
    '<input type="checkbox" checked.bind="uncertain">',
    '<input type="checkbox" model.bind="id" checked.bind="nested.selected">',
    '<input value.bind="title">',
  ].join('\n');
  const f = await fixture(html);
  try {
    const reverse = f.at('reverse"')!;
    expect(reverse).toMatchObject({direction:'target-to-source',effect:'assignment',valueType:'boolean',setter:'possible'});
    expect(reverse.detail).toMatch(/undefined/);
    const issues = f.app.appDiagnostics({kind:'app-diagnostics',sourceFile:{filePath:view},page:{size:100}}).value.rows;
    expect(issues.some(issue => issue.diagnosticKind === 'binding-source-assignment-strictness'
      && issue.source?.start === html.indexOf('reverse"'))).toBe(true);
    expect(f.at('managed')).toMatchObject({effect:'none',direction:'source-to-target'});
    expect(f.at('reverseMulti')).toMatchObject({effect:'unknown',direction:'target-to-source'});
    expect(f.at('multi"')).toMatchObject({effect:'array-selection',setter:'bypassed',valueName:'id',
      valueSource:{path:view,start:html.indexOf('id"',html.indexOf('multi"'))}});
    expect(f.at('checked.bind="radio','checked.bind="'.length)).toMatchObject({control:'radio',valueType:'number',effect:'assignment'});
    expect(f.at('tags')).toMatchObject({effect:'set-membership',setter:'bypassed'});
    expect(f.at('map"')).toMatchObject({effect:'map-entry',setter:'bypassed'});
    for (const m of ['dynamic','uncertain']) expect(f.at(m)).toMatchObject({effect:'unknown',setter:'unknown'});
    expect(f.at('nested.')).toBeUndefined();
    expect(f.at('nested.selected',7)).toMatchObject({effect:'array-membership',sourceName:'nested.selected'});
    expect(f.at('title')).toMatchObject({control:'input',effect:'assignment',valueType:'string'});
  } finally { f.dispose(); }
},60_000);
