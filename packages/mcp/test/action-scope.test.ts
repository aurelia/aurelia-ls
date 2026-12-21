import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { cli, server } from './support/entries.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Actions = { nextCall: Call; recheckCall: Call; configurationCall: Call; compareCall: Call };
const filePath = 'generated/app.html';
const config = 'aurelia.project.json';
const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './generated/app.html';
@customElement({ name: 'desk-app', template }) export class App { message = 'desk'; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const html = '\uFEFF<!-- 📦 -->\r\n<p>${message}</p>';

async function review(run: (api: {
  ask(call: Call): Promise<SemanticRuntimeAnswer<Actions> & { text: string }>;
  scope: { workspaceRoot: string; excludedWorkspaceRoots: string[] };
  save(value: object): void;
  plan: Call;
}) => Promise<void>) {
  const app = routerReviewApp();
  const client = new Client({ name: 'scope-review', version: '1' });
  const scope = { workspaceRoot: app.root, excludedWorkspaceRoots: ['sibling'] };
  const ask = async (call: Call) => {
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { ...reply.structuredContent!.value as SemanticRuntimeAnswer<Actions>, text };
  };
  const plan = { name: 'aurelia_rename', arguments: {
    ...scope, filePath, offset: html.indexOf('message') + 1,
    newName: 'note', expectedText: 'message', page: { size: 1 },
  } };
  try {
    mkdirSync(path.join(app.root, 'generated'));
    app.save('app.ts', script);
    app.save(filePath, html);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    await run({ scope, ask, save: value => app.save(config, JSON.stringify(value)), plan });
  } finally { await client.close(); app.dispose(); }
}

test('replaying a page or plan after losing its owner is invalid, not a successful chooser', async () => {
  await review(async ({ ask, save, plan, scope }) => {
    save({ version: 2 });
    const before = await ask({ name: 'aurelia_check', arguments: { ...scope, filePath, view: 'baseline' } });
    expect(before.value).toMatchObject({ projectRoot: expect.any(String), count: 0 });
    const first = await ask(plan);
    expect(first).toMatchObject({ result: 'answered', value: { status: 'available', editCount: 2 } });
    const { nextCall, recheckCall } = first.value;
    const accepted = await ask(recheckCall);
    expect(accepted.value).toMatchObject({ edits: expect.arrayContaining([
      expect.objectContaining({ source: expect.objectContaining({ path: filePath, start: html.indexOf('message') }),
        oldText: 'message', newText: 'note' }),
      expect.objectContaining({ source: expect.objectContaining({ path: 'app.ts', start: script.indexOf('message') }),
        oldText: 'message', newText: 'note' }),
    ]) });
    save({ version: 2, authoredSources: { excludedRoots: ['generated'] } });
    for (const call of [nextCall, recheckCall]) {
      const lost = await ask(call);
      expect(lost).toMatchObject({ result: 'invalid', coverage: 'not-applicable', value: { nextCall: null } });
      expect(lost.value).not.toHaveProperty('edits');
      expect(lost.value).not.toHaveProperty('recheckCall');
      expect(lost.text).toMatch(/restart/i);
    }
    const missing = await ask(before.value.compareCall);
    expect(missing).toMatchObject({
      result: 'answered', selection: 'absent', coverage: 'not-applicable', value: {
        comparison: 'unavailable', configuration: { appliedExcludedSourceRootDirs: [expect.stringContaining('generated')] },
        configurationCall: { name: 'aurelia_check', arguments: {
          ...scope, filePath: expect.stringContaining(config), projectKey: before.value.compareCall.arguments.projectKey,
        } },
      },
    });
    expect(missing.value).not.toHaveProperty('totals');
    expect(missing.text).toContain('No comparison');
    expect((await ask(missing.value.configurationCall)).value).toMatchObject({
      view: 'configuration', diagnosticCount: 0, appliedExcludedSourceRootDirs: [expect.stringContaining('generated')],
    });
    const fresh = await ask(plan);
    expect(fresh).toMatchObject({ selection: 'absent' });
    save({ version: 2 });
    expect((await ask(plan)).value).toMatchObject({ status: 'available', editCount: 2 });
    expect((await ask(before.value.compareCall)).value).toMatchObject({ comparison: 'reported', before: 0, after: 0 });
  });
}, 90_000);

test('file inquiries show rejected scope and a usable configuration call, without counting it as a template finding', async () => {
  await review(async ({ ask, scope, save, plan }) => {
    const policy = { version: 1, frameworkProfile: 'installed', authoredSources: { excludedRoots: ['generated'] } };
    save(policy);
    for (const call of [
      { name: 'aurelia_check', arguments: { ...scope, filePath, page: { size: 0 } } },
      { name: 'aurelia_rename', arguments: { ...scope, filePath, offset: html.indexOf('message') } },
      plan,
    ]) {
      const result = await ask(call);
      expect(result.value).toMatchObject({
        configuration: { applicationState: 'rejected', appliedExcludedSourceRootDirs: [], unappliedSourceScope: true },
        configurationCall: { name: 'aurelia_check', arguments: {
          ...scope, projectKey: expect.any(String), filePath: expect.stringContaining(config),
        } },
      });
      expect(result.text).toContain('source scope did not fully apply');
      expect(result.text).toContain(JSON.stringify(result.value.configurationCall));
      expect(result.text).toContain('rejected');
      if (call.name === 'aurelia_check') expect(result.page?.totalRows).toBe(0);
      if (call === plan) {
        expect(result).toMatchObject({ coverage: 'open', value: {
          reason: 'source-not-editable', status: 'not-available', edits: [], nextCall: null, recheckCall: null,
        } });
        expect(result.text).toContain('No edit plan.');
        expect(result.text).not.toContain('Proposed edits');
        expect((await ask(result.value.configurationCall)).value).toMatchObject({
          view: 'configuration', applicationState: 'rejected', appliedExcludedSourceRootDirs: [],
        });
      }
    }
    // A warning on a different property must not disable accepted exclusions.
    save({ version: 2, frameworkProfile: 'unknown', authoredSources: { excludedRoots: ['build'] } });
    const usable = await ask(plan);
    expect(usable.value).toMatchObject({
      status: 'available', editCount: 2, configuration: {
        applicationState: 'partial', appliedExcludedSourceRootDirs: [expect.stringMatching(/[\\/]build$/)],
      },
    });
    const repeat = await ask(usable.value.recheckCall);
    expect(repeat.value).toMatchObject({ configurationCall: usable.value.configurationCall, editCount: 2 });
  });
}, 90_000);

test('expert CLI: a lost source boundary withholds both rename paths but not reference reads', async () => {
  const app = routerReviewApp();
  try {
    mkdirSync(path.join(app.root, 'generated'));
    app.save('app.ts', script);
    app.save(filePath, html);
    const cursor = { filePath, line: 1, character: 6 };
    const queries = [
      { kind: 'template-rename', cursor, newName: 'note' },
      { kind: 'template-rename-from-typescript', newName: 'note',
        cursor: { filePath: 'app.ts', line: 2, character: script.split('\n')[2]!.indexOf('message') + 1 } },
      { kind: 'template-references', cursor, page: { size: 2 } },
    ];
    const requests = [
      { name: 'app-query', arguments: { workspaceRoot: app.root, queryKind: 'template-rename', cursor, newName: 'note' } },
      { name: 'app-query-batch', arguments: { workspaceRoot: app.root, queries } },
    ];
    for (const [invalid, roots] of [[true, [false]], [false, ['build']]] as const) {
      app.save(config, JSON.stringify({ version: 1, authoredSources: { excludedRoots: roots } }));
      const output = execFileSync(process.execPath, [cli, '--expert', '--jsonl'], {
        encoding: 'utf8', windowsHide: true, input: requests.map(row => JSON.stringify(row) + '\n').join(''),
      });
      const [single, batch] = output.trimEnd().split(/\r?\n/).map(line => JSON.parse(line).value);
      const [fromTemplate, fromScript, refs] = batch.value.rows;
      expect(refs.answer).toMatchObject({ result: 'answered', selection: 'exact', value: { rows: expect.any(Array) } });
      expect(refs.answer.value.rows.length).toBeGreaterThan(0);
      for (const answer of [single, fromTemplate.answer, fromScript.answer]) {
        expect(answer.result).toBe('answered');
        if (invalid) {
          expect(answer).toMatchObject({ coverage: 'open', summary: expect.stringContaining(config),
            value: { status: 'not-available', edits: [], reason: 'source-not-editable' } });
        } else {
          expect(answer.value.status).toBe('available');
          expect(answer.value.edits).toHaveLength(2);
        }
      }
    }
  } finally { app.dispose(); }
}, 90_000);
