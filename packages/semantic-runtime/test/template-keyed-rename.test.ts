import { expect, test } from 'vitest';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

const board = '<p title.bind="sailings[selected].destination" id.bind="sailings[selected].time" class.bind="sailings[selected].quay"></p>';
const state = `selected = 0;
  readonly sailings = [{ destination:'North', time:'10:25', quay:'B4' }];
  next() { this.selected = (this.selected + 1) % this.sailings.length; }`;
const component = (fields: string) => `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name:'harbor-board',template }) export class App { ${fields} }
new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`;

async function project(html: string, fields = state, extra = '') {
  const { root, save, dispose } = routerReviewApp();
  const ts = component(fields) + extra;
  save('app.ts', ts);
  save('app.html', html);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  return { app, html, ts, dispose() { runtime.retireWorkspaceIncarnation(); dispose(); } };
}

function cursor(filePath: string, text: string, start: number) {
  expect(start).toBeGreaterThanOrEqual(0);
  const offset = start + 1;
  const lines = text.slice(0, offset).split('\n');
  return { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
}

function spans(filePath: string, text: string, word: string) {
  return [...text.matchAll(new RegExp(word, 'gu'))].map(match => ({
    path: filePath, start: match.index, end: match.index + word.length,
  }));
}

test('the dynamic key is a scope reference at every binding, not the array element it selects', async () => {
  const { app, ts, html, dispose } = await project(board);
  try {
    for (const [name, newName] of [['selected', 'current'], ['sailings', 'crossings']] as const) {
      const expected = [...spans('app.html', html, name), ...spans('app.ts', ts, name)];
      expect(expected).toHaveLength(name === 'selected' ? 6 : 5);
      const edits = expected.map(source => ({ source, oldText: name, newText: newName }));
      for (const source of expected) {
        const script = source.path === 'app.ts';
        const at = cursor(source.path, script ? ts : html, source.start);
        const kind = script ? 'template-rename-from-typescript' : 'template-rename';
        const answer = app.ask({ kind, cursor: at, newName });
        expect(answer).toMatchObject({
          result: 'answered', coverage: 'complete',
          value: { selectedMemberName: name, status: 'available', candidateRows: [], edits },
        });
        expect(app.ask({ kind: 'template-references', cursor: at, includeDeclaration: true })).toMatchObject({
          coverage: 'complete', value: { candidateRows: [], rows: expected.map(source => ({ source })) },
        });
      }
    }
    const key = cursor('app.html', html, html.indexOf('selected'));
    expect(app.ask({ kind: 'template-rename', cursor: key })).toMatchObject({
      value: { status: 'available', placeholder: 'selected', edits: [], templateReferenceCount: 3 },
    });
    expect(app.ask({ kind: 'template-rename', cursor: key, newName: 'sailings' })).toMatchObject({
      value: { status: 'not-available', reason: 'name-conflict', edits: [] },
    });
  } finally { dispose(); }
}, 60_000);

test('a same-spelling dictionary member or open member still blocks both rename directions', async () => {
  const extra = '<span>${labels.selected} ${opaque.selected}</span>';
  const { app, ts, html, dispose } = await project(board + extra, state + ' labels: Record<string,string> = {}; opaque: unknown;');
  try {
    const unresolved = spans('app.html', html, 'selected').slice(-2);
    const candidateRows = [
      { source: unresolved[0], candidateReason: 'index-signature-target' },
      { source: unresolved[1], candidateReason: 'target-open' },
    ];
    for (const script of [false, true]) {
      const text = script ? ts : html;
      const at = cursor(script ? 'app.ts' : 'app.html', text, text.indexOf('selected'));
      const kind = script ? 'template-rename-from-typescript' : 'template-rename';
      expect(app.ask({ kind, cursor: at, newName: 'current' })).toMatchObject({
        coverage: 'open', value: { reason: 'unresolved-candidates', candidateRows, edits: [] },
      });
      expect(app.ask({ kind: 'template-references', cursor: at })).toMatchObject({ coverage: 'open', value: { candidateRows } });
    }
  } finally { dispose(); }
}, 60_000);

test('repeat locals and literal key strings do not join the scope member edit', async () => {
  const extra = '<i repeat.for="selected of indices">${sailings[selected].time}</i><b>${labels[\'selected\']}</b>';
  const { app, ts, html, dispose } = await project(board + extra, state + ' indices: number[] = [0]; labels: Record<string,string> = {};');
  try {
    const key = cursor('app.html', html, html.indexOf('selected'));
    expect(app.ask({ kind: 'template-rename', cursor: key, newName: 'current' })).toMatchObject({
      coverage: 'complete', value: { status: 'available', candidateRows: [],
        edits: [...spans('app.html', board, 'selected'), ...spans('app.ts', ts, 'selected')].map(source => ({ source })) },
    });
    const shadow = cursor('app.html', html, html.lastIndexOf('selected]'));
    expect(app.ask({ kind: 'template-rename', cursor: shadow, newName: 'index' })).toMatchObject({
      value: { edits: spans('app.html', html, 'selected').slice(3, 5).map(source => ({ source, newText: 'index' })) },
    });
    const literal = cursor('app.html', html, html.lastIndexOf('selected'));
    expect(app.ask({ kind: 'template-rename', cursor: literal, newName: 'current' })).toMatchObject({
      value: { status: 'not-available', edits: [] },
    });
  } finally { dispose(); }
}, 60_000);

test('an index operation cannot confer a declaration on an unresolved key', async () => {
  const { app, html, dispose } = await project(board, 'sailings: string[] = [];');
  try {
    const key = cursor('app.html', html, html.indexOf('selected'));
    expect(app.ask({ kind: 'template-rename', cursor: key, newName: 'current' })).toMatchObject({
      value: { status: 'not-available', reason: 'no-source-backed-member', edits: [] },
    });
  } finally { dispose(); }
}, 60_000);

test('a literal access to the renamed member cannot disappear from the migration', async () => {
  const { app, ts, html, dispose } = await project(board + "<b>${$this['selected']}</b>");
  try {
    const key = cursor('app.html', html, html.indexOf('selected'));
    const declaration = cursor('app.ts', ts, ts.indexOf('selected'));
    for (const [kind, at] of [['template-rename', key], ['template-rename-from-typescript', declaration]] as const) {
      expect(app.ask({ kind, cursor: at, newName: 'current' })).toMatchObject({
        value: { status: 'not-available', reason: 'source-not-editable', edits: [] },
      });
    }
  } finally { dispose(); }
}, 60_000);

test('a finite property target does not own its coincidentally named key expression', async () => {
  const { app, ts, html, dispose } = await project('<b>${pair[selected]}</b>', "selected: 'selected' = 'selected'; pair = { selected: 'label' };");
  try {
    const property = cursor('app.ts', ts, ts.indexOf('selected: \'label\''));
    const answer = app.ask({ kind: 'template-rename-from-typescript', cursor: property, newName: 'other' });
    expect(answer).toMatchObject({ value: { status: 'not-available', reason: 'source-not-editable', edits: [] } });
    expect(app.ask({ kind: 'template-references', cursor: property })).toMatchObject({
      value: { rows: [{ source: { path: 'app.html', start: html.indexOf('pair'), end: html.indexOf(']') + 1 } }] },
    });
    const key = cursor('app.html', html, html.indexOf('selected'));
    const plan = app.ask({ kind: 'template-rename', cursor: key, newName: 'current' }).value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('available');
    expect(plan.edits).toMatchObject([
      { source: spans('app.html', html, 'selected')[0] },
      { source: spans('app.ts', ts, 'selected')[0] },
    ]);
  } finally { dispose(); }
}, 60_000);

test('a string index can reach the very member being renamed; an open receiver proves no numeric index either', async () => {
  for (const [expression, fields, candidateReason] of [
    ['$this[selected]', "selected: string = 'selected'; [key: string]: unknown;", 'index-signature-target'],
    ['labels[selected]', "selected = 'item'; labels: Record<string, string> = {};", 'index-signature-target'],
    ['missing[selected]', 'selected = 0;', 'target-open'],
  ] as const) {
    const { app, ts, html, dispose } = await project('<b>${' + expression + '}</b>', fields);
    try {
      const source = spans('app.html', html, 'selected')[0];
      for (const script of [false, true]) {
        const text = script ? ts : html;
        const at = cursor(script ? 'app.ts' : 'app.html', text, text.indexOf('selected'));
        const kind = script ? 'template-rename-from-typescript' : 'template-rename';
        expect(app.ask({ kind, cursor: at, newName: 'current' })).toMatchObject({
          coverage: 'open', value: { reason: 'unresolved-candidates', candidateRows: [{ source, candidateReason }], edits: [] },
        });
      }
    } finally { dispose(); }
  }
}, 60_000);

test('a numeric receiver does not close an unclassified alternative in the key type', async () => {
  for (const type of ['number | String', 'number | (string & {})']) {
    // At runtime the key value is 'selected', so changing only the variable name would break this self lookup.
    const { app, ts, html, dispose } = await project('<b>${$this[selected]}</b>',
      `selected: ${type} = 'selected'; [index: number]: unknown;`);
    try {
      const source = spans('app.html', html, 'selected')[0]!;
      const key = cursor('app.html', html, source.start);
      const declaration = cursor('app.ts', ts, ts.indexOf('selected'));
      for (const [kind, at] of [['template-rename', key], ['template-rename-from-typescript', declaration]] as const) {
        expect(app.ask({ kind, cursor: at, newName: 'current' })).toMatchObject({
          coverage: 'open',
          value: { reason: 'unresolved-candidates', candidateRows: [{ source, candidateReason: 'index-signature-target' }], edits: [] },
        });
      }
    } finally { dispose(); }
  }
}, 60_000);

test('a numeric literal union still proves every possible key numeric', async () => {
  const { app, html, dispose } = await project(board, 'selected: 0 | 1 = 0; sailings = [{destination:"North", time:"10:25", quay:"B4"}];');
  try {
    const key = cursor('app.html', html, html.indexOf('selected'));
    expect(app.ask({ kind: 'template-rename', cursor: key, newName: 'current' })).toMatchObject({
      coverage: 'complete', value: { status: 'available', templateReferenceCount: 3, candidateRows: [] },
    });
  } finally { dispose(); }
}, 60_000);

test('a key cannot be renamed when a second owner binds the same token to another declaration', async () => {
  const { app, ts, html, dispose } = await project(board, state,
    `@customElement({ name:'other-board',template }) export class Other { ${state} }`);
  try {
    const declaration = cursor('app.ts', ts, ts.indexOf('selected'));
    const query = { kind: 'template-rename-from-typescript', cursor: declaration, newName: 'current' } as const;
    expect(app.ask(query)).toMatchObject({ value: { status: 'not-available', reason: 'shared-template-targets', edits: [] } });
    const key = cursor('app.html', html, html.indexOf('selected'));
    expect(app.ask({ ...query, kind: 'template-rename', cursor: key })).toMatchObject({
      value: { status: 'not-available', edits: [] },
    });
  } finally { dispose(); }
}, 60_000);
