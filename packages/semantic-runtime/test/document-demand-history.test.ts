import path from 'node:path';
import { expect, test } from 'vitest';
import type {
  SemanticAppDiagnosticsResult,
  SemanticRuntimeAppQueryRequest,
  SemanticTemplateCursorInfoResult,
} from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { routerReviewApp } from './support/router-review-app.js';

const focus = {
  analysisDepth: 'binding-observation', appRetention: 'retain-app',
  diagnosticProjection: 'type-projection', includeAuthoringTemplates: true,
} as const;

function diagnostics(file: string | null, hint = file): SemanticRuntimeAppQueryRequest {
  return {
    ...focus, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', page: { size: 200 },
    sourceFilePath: hint, ...(file ? { sourceFile: { filePath: file } } : {}),
  };
}

function cursor(filePath: string, offset: number, hint = filePath): SemanticRuntimeAppQueryRequest {
  return {
    ...focus, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', sourceFilePath: hint,
    cursor: { filePath, line: 0, character: offset, offset },
  };
}

const entrypoint = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { Badge } from './badge';
import { Dispatch } from './dispatch';
import { Pack, Pick } from './tickets';
import template from './app.html';
@customElement({ name:'desk-app', dependencies: [Badge, Dispatch, Pack, Pick], template }) export class App { active = { title: 'Ready' }; }
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:App }).start();`;
const tickets = `import { customElement } from '@aurelia/runtime-html';
import template from './ticket.html';
@customElement({ name: 'pack-ticket', template }) export class Pack { label = 'Done'; }
@customElement({ name: 'pick-ticket', template }) export class Pick {}`;
const badge = '<p>🚚 ${job.title}</p>';
const sender = '<div>${alternate.cost}</div>';

function dispatchBoard() {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  save('app.ts', entrypoint);
  save('app.html', '<job-badge job.bind="active"></job-badge><dispatch-list></dispatch-list><pack-ticket></pack-ticket><pick-ticket></pick-ticket>');
  save('badge.html', badge);
  save('badge.ts', `import { customElement, bindable } from '@aurelia/runtime-html';
import template from './badge.html';
@customElement({ name: 'job-badge', aliases: ['shipment-badge'], template }) export class Badge { @bindable job: any; }`);
  save('tickets.ts', tickets);
  save('ticket.html', '<h2>${label}</h2>');
  save('dispatch.html', sender);
  save('dispatch.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './dispatch.html';
import { Badge } from './badge';
@customElement({ name: 'dispatch-list', template, dependencies: [Badge] })
export class Dispatch { alternate = { cost: 50 }; }`);
  save('offline.html', '<p>Independent</p>');
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const read = async <T>(query: SemanticRuntimeAppQueryRequest) => {
    const answer = await workspace.run(({ runtime }) => runtime.answerAppQuery(query));
    expect(answer).toMatchObject({ result: 'answered', coverage: 'complete' });
    return answer.value as T;
  };
  return {
    workspace, save, badgeFile: path.join(root, 'badge.html'), ticketFile: path.join(root, 'ticket.html'),
    diagnose: (file: string | null, hint = file) => read<SemanticAppDiagnosticsResult>(diagnostics(file, hint)),
    info: (file: string, at: number, hint = file) => read<SemanticTemplateCursorInfoResult>(cursor(file, at, hint)),
    async dispose() { await workspace.dispose(); fixture.dispose(); },
  };
}

test('a previously unrelated template can become an incoming writer through a component alias', async () => {
  const { workspace, save, badgeFile, info, diagnose, dispose } = dispatchBoard();
  const word = badge.indexOf('title');
  const source = { path: 'badge.html', start: word, end: word + 5 };
  const hover = () => info(badgeFile, word + 1);
  const title = (model: string, typeDisplay: string) => ({
    activeSource: source, selectedMemberName: 'title', diagnostics: [],
    selectedMember: { name: 'title', typeDisplay, source: {
      path: 'app.ts', start: model.indexOf('title:'), end: model.indexOf('title:') + 5,
    } },
  });
  try {
    const first = await workspace.runWithReceipt(({ runtime }) => runtime.answerAppQuery(diagnostics(badgeFile)));
    try {
      expect(first.value.value).toMatchObject({ rows: [], templateScope: { representation: 'represented', appResources: 1 } });
      expect(await hover()).toMatchObject(title(entrypoint, 'string'));
      let runs = 0;
      // Silent closed-file update during the managed call: no editor, watcher, or change of target.
      await expect(workspace.run(async ({ runtime }) => {
        runs++;
        const value = await runtime.answerAppQuery(diagnostics(badgeFile));
        save('dispatch.html', sender + '<shipment-badge job.bind="alternate"></shipment-badge>');
        return value;
      })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
      expect(runs).toBe(1);
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(first.receipt))).toBe(false);
    } finally { first.receipt.dispose(); }

    const missing = { source, diagnosticKind: 'missing-expression-member', severity: 'warning' };
    const combined = await hover();
    expect(combined).toMatchObject({
      activeSource: source, selectedMember: null, memberOwnerType: { shapeKind: 'union' }, diagnostics: [missing],
    });
    expect(combined.memberOwnerType?.display).toContain('title: string');
    expect(combined.memberOwnerType?.display).toContain('cost: number');
    expect((await diagnose(badgeFile)).rows).toMatchObject([missing]);

    save('dispatch.html', sender + '<shipment-badge></shipment-badge>');
    const weak = { source, diagnosticKind: 'weak-expression-member-owner', severity: 'information' };
    expect(await hover()).toMatchObject({
      activeSource: source, selectedMember: null, memberOwnerType: { display: 'any' }, diagnostics: [weak],
    });
    expect((await diagnose(badgeFile)).rows).toMatchObject([weak]);
    save('dispatch.html', sender);
    expect((await diagnose(badgeFile)).rows).toEqual([]);
    expect(await hover()).toMatchObject(title(entrypoint, 'string'));

    const moved = entrypoint.replace("active = { title: 'Ready' }", 'idle = false; active = { title: 121 }');
    save('app.ts', moved);
    expect(await hover()).toMatchObject(title(moved, 'number'));
    save('app.ts', entrypoint);
    expect(await hover()).toMatchObject(title(entrypoint, 'string'));
  } finally { await dispose(); }
}, 60_000);

test('the query subject, not a file hint or an earlier read, selects co-owners and coverage', async () => {
  const { save, badgeFile, ticketFile, info, diagnose, dispose } = dispatchBoard();
  const source = { path: 'ticket.html', start: 6, end: 11 };
  const missing = {
    source, diagnosticKind: 'missing-expression-member', severity: 'error',
    summary: expect.stringContaining('<pick-ticket>'),
  };
  const pack = {
    ownerName: 'Pack', activeSource: source,
    selectedMember: { name: 'label', typeDisplay: 'string', source: { path: 'tickets.ts', start: tickets.indexOf('label') } },
  };
  try {
    // Demand the shared view before anything that might widen to the whole app.
    const cold = await diagnose(ticketFile);
    expect(cold).toMatchObject({
      templateScope: { request: 'template-file', representation: 'represented', sharedFiles: 1, appResources: 2 },
      rows: [missing],
    });
    const contexts = await info(ticketFile, 7);
    expect(contexts).toMatchObject({
      activeSource: source, diagnostics: [missing],
      sharedOwnerContexts: [pack, { ownerName: 'Pick', activeSource: source, selectedMember: null }],
    });
    expect(await info(badgeFile, badge.indexOf('title') + 1)).toMatchObject({ selectedMember: { typeDisplay: 'string' } });
    const check = () => diagnose(ticketFile, badgeFile);
    expect(await check()).toEqual(cold);
    expect(await info(ticketFile, 7, badgeFile)).toEqual(contexts);
    expect((await diagnose(badgeFile, ticketFile)).rows).toEqual([]);

    const repaired = tickets.replace('class Pick {}', 'class Pick { label=0; }');
    save('tickets.ts', repaired);
    expect((await check()).rows).toEqual([]);
    expect(await info(ticketFile, 7)).toMatchObject({
      activeSource: source, diagnostics: [], sharedOwnerContexts: [pack, {
        ownerName: 'Pick', activeSource: source, selectedMember: {
          name: 'label', typeDisplay: 'number', source: { path: 'tickets.ts', start: repaired.lastIndexOf('label') },
        },
      }],
    });
    save('tickets.ts', tickets);
    expect((await check()).rows).toMatchObject([missing]);

    // sourceFilePath alone selects a project. No file filter was requested.
    expect(await diagnose(null, badgeFile)).toMatchObject({
      rows: [missing], templateScope: {
        request: 'project', representation: 'partial', sharedFiles: 1, appResources: 5,
        representedCandidates: 4, candidateFiles: 5, unrepresentedExamples: ['offline.html'],
      },
    });
  } finally { await dispose(); }
}, 60_000);

test('an unmounted TypeScript root can change the declaration without changing the displayed member type', async () => {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  const text = '<p>🚚 ${active.label}</p><next-job></next-job>';
  const declaration = (member: string) =>
    `import './model'; declare module './model' { interface Job { ${member}: string; } }`;
  save('model.ts', 'export interface Job { id: number; }');
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import type { Job } from './model';
import template from './app.html';
@customElement({ name: 'next-job', template: '<i>Next</i>' }) class Next {}
@customElement({ name: 'job-app', template, dependencies: [Next] }) export class App { declare active: Job; }
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:App }).start();`);
  save('app.html', text);
  const target = path.join(root, 'app.html');
  const start = text.indexOf('label');
  const field = declaration('label').indexOf('label');
  // Neither file is imported or registered by the app. Both are part of its TS project.
  const swap = (east: boolean) => {
    save('east.ts', declaration(east ? 'label' : 'route'));
    save('west.ts', declaration(east ? 'route' : 'label'));
  };
  swap(true);
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const point = cursor(target, start + 1);
  const at = (file: string) => ({
    activeSource: { path: 'app.html', start, end: start + 5 }, diagnostics: [],
    selectedMember: { name: 'label', typeDisplay: 'string', source: { path: file, start: field, end: field + 5 } },
  });
  const read = () => workspace.run(({ runtime }) => runtime.answerAppQuery(point));
  try {
    const { value, receipt } = await workspace.runWithReceipt(({ runtime }) => runtime.answerAppQuery(point));
    try {
      expect(value.value).toMatchObject(at('east.ts'));
      swap(false);
      // Ask the cursor first: another query must not have to repair hit testing.
      expect((await read()).value).toMatchObject(at('west.ts'));
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(receipt))).toBe(false);
    } finally { receipt.dispose(); }
    swap(true);
    expect((await read()).value).toMatchObject(at('east.ts'));
  } finally { await workspace.dispose(); fixture.dispose(); }
}, 60_000);
