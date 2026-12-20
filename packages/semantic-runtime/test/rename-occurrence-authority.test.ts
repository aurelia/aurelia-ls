import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const view = path.join(root, 'src/app.html');
const script = path.join(root, 'src/app.ts');

async function fixture(markup: string, fields: string, extra = '') {
  const model = readFileSync(script, 'utf8').replace("message = 'Hello semantic runtime';", () => fields) + extra;
  const files = new Map([[view, markup], [script, model]]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  const open = () => runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  let app = await open();
  function cursor(filePath: string, marker: string) {
    const text = files.get(filePath)!;
    const start = text.indexOf(marker);
    if (start < 0) throw new Error('Missing ' + marker);
    const offset = start + 1;
    const prefix = text.slice(0, offset).split('\n');
    return { filePath, line: prefix.length - 1, character: prefix.at(-1)!.length, offset };
  }
  return {
    model,
    async change(file: string, text: string) { files.set(file, text); app = await open(); },
    refs(file: string, marker: string) {
      const result = app.ask({ kind: 'template-references', cursor: cursor(file, marker), includeDeclaration: true, page: { size: 100 } });
      return { coverage: result.coverage, ...result.value as SemanticTemplateReferencesResult };
    },
    plan(file: string, marker: string, newName?: string, detail: 'compact' | 'handles' = 'compact') {
      const result = app.ask({ kind: file === script ? 'template-rename-from-typescript' : 'template-rename',
        cursor: cursor(file, marker), newName, detail });
      return result.value as SemanticTemplateRenameResult;
    },
    dispose() { runtime.retireWorkspaceIncarnation(); },
  };
}

function expectEdits(plan: SemanticTemplateRenameResult, inputs: readonly [string, string, string, string][]) {
  expect(plan, plan.displayText).toMatchObject({ status: 'available', reason: null, candidateRows: [] });
  expect(plan.edits.map(e => [e.source?.path, e.source?.start, e.source?.end, e.oldText, e.newText])).toEqual(
    inputs.map(([file, text, before, after]) => {
      const start = text.indexOf(before);
      expect(start).toBeGreaterThanOrEqual(0);
      return ['src/' + path.basename(file), start, start + before.length, before, after];
    }),
  );
}

test('an implicit binding reads a property but the same token also names the target', async () => {
  const body = 'disabled = true; value = "original"; firstName = "Ada"; other = 1;';
  const markup = '<button disabled.bind>Go</button>\r\n<input value.bind><input first-name.bind><p>${disabled} ${value} ${firstName} ${other}</p>';
  const f = await fixture(markup, body);
  try {
    for (const [name, next] of [['disabled','isDisabled'], ['value','address'], ['firstName','label']] as const) {
      for (const [file, marker] of [[script,name+' ='], [view,name+'}']] as const) {
        for (const destination of [undefined, next]) {
          const r = f.plan(file, marker, destination);
          expect(r, r.displayText).toMatchObject({status:'not-available', edits:[]});
          expect(r.displayText).toMatch(/implicit.*app\.html/i);
        }
      }
    }
    expect(f.refs(view,'disabled}').rows.map(row=>row.source?.start)).toContain(markup.indexOf('disabled.bind'));
    expectEdits(f.plan(script,'other =','spare'), [[view, markup, 'other','spare'],[script, f.model,'other','spare']]);
    for (const suffix of ['=""', "=''"]) {
      await f.change(view, '<input value.bind'+suffix+'>\n<span>Never edit me</span>${value}');
      expect(f.plan(script,'value =','address')).toMatchObject({status:'not-available', edits:[]});
      expect(f.plan(view,'value}','address')).toMatchObject({status:'not-available', edits:[]});
    }
    const direct = '<input value.bind="value">';
    await f.change(view, direct);
    const healthy = f.plan(script, 'value =','address');
    expect(healthy.edits.map(e=>[e.source?.start,e.oldText,e.newText])).toEqual([
      [direct.lastIndexOf('value'),'value','address'],[f.model.indexOf('value ='),'value','address'],
    ]);
  } finally { f.dispose(); }
}, 90_000);

test('a shorthand object value also supplies a payload key, unlike an explicit identical alias', async () => {
  const bad = '<button click.trigger="send({nested: {ticket}})"></button>\r\n<p>${ticket}</p>';
  const f = await fixture(bad, 'ticket = 4089; send(data: {nested: {ticket:number}}) { return data.nested.ticket; }');
  try {
    for (const [file, marker] of [[script,'ticket ='],[view,'ticket}</p>'],[view,'ticket}})']] as const) {
      for (const destination of [undefined,'currentTicket']) {
        const r = f.plan(file,marker,destination,'handles');
        expect(r,r.displayText).toMatchObject({status:'not-available', edits:[]});
        expect(r.displayText).toMatch(/shorthand.*app\.html/i);
      }
    }
    const explicit = bad.replace('{ticket}', '{ticket: ticket}');
    await f.change(view, explicit);
    const a = f.plan(view,'ticket}</p>','currentTicket');
    const b = f.plan(script,'ticket =','currentTicket');
    expect(a.status).toBe('available');
    expect(a.edits).toEqual(b.edits);
    expect(a.edits.map(e=>[e.source?.start,e.oldText,e.newText])).toEqual([
      [explicit.indexOf('ticket}}'),'ticket','currentTicket'], [explicit.lastIndexOf('ticket'),'ticket','currentTicket'],
      [f.model.indexOf('ticket ='),'ticket','currentTicket'],
    ]);
    await f.change(view,bad);
    expect(f.plan(script,'ticket =','note')).toMatchObject({status:'not-available', edits:[]});
  } finally { f.dispose(); }
}, 90_000);
