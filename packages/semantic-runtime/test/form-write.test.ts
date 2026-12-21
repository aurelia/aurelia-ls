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

async function fixture(html:string, vm = model) {
  const overlay = new MutableProjectSourceOverlay();
  const write = (file:string, text:string) => overlay.write(path.join(root,file),text);
  write(view,html);
  write(script,vm);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const open = () => runtime.openApp({analysisDepth:'binding-observation',includeAuthoringTemplates:true});
  let app = await open();
  return {
    runtime,
    get app() { return app; },
    async change(file:string,text:string) { write(file,text); app = await open(); },
    at(marker:string, skip = 0, filePath = view) {
      const current = overlay.readFile(path.join(root,filePath))!;
      const start = current.indexOf(marker);
      if (start < 0) throw new Error('Missing ' + marker);
      const offset = start + skip;
      const lines = current.slice(0,offset).split('\n');
      const cursor = {filePath,line:lines.length-1,character:lines.at(-1)!.length,offset};
      return (app.ask({kind:'template-cursor-info',cursor}).value as SemanticTemplateCursorInfoResult).formWrite;
    },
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
      sourceName:'selected',sourceType:'Area[]',converters:[],
      declarationSource:{path:script,start:model.indexOf('set selected')+4},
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
    expect(f.at('lead')).toMatchObject({control:'select',effect:'assignment',converters:['minutes'],sourceName:'lead'});
    expect(f.at('lead')!.detail).toContain('fromView');
    const before = f.app;
    await f.change(view,html.replace('selected"', 'selected | copy"'));
    expect(before.isCurrent()).toBe(false);
    const copy = f.at('selected')!;
    expect(copy).toMatchObject({effect:'array-membership',converters:['copy'],setter:'bypassed'});
    expect(copy.summary).toContain("returned by 'copy'");
    expect(copy.detail).toMatch(/bypasses fromView.*copy/i);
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
    expect(f.at('multi"')).toMatchObject({effect:'array-selection',setter:'bypassed'});
    expect(f.at('checked.bind="radio','checked.bind="'.length)).toMatchObject({control:'radio',valueType:'number',effect:'assignment'});
    expect(f.at('tags')).toMatchObject({effect:'set-membership',setter:'bypassed'});
    expect(f.at('map"')).toMatchObject({effect:'map-entry',setter:'bypassed'});
    for (const m of ['dynamic','uncertain']) expect(f.at(m)).toMatchObject({effect:'unknown',setter:'unknown'});
    expect(f.at('nested.')).toBeUndefined();
    expect(f.at('nested.selected',7)).toMatchObject({effect:'array-membership',sourceName:'nested.selected'});
    expect(f.at('title')).toMatchObject({control:'input',effect:'assignment',valueType:'string'});
  } finally { f.dispose(); }
},60_000);
