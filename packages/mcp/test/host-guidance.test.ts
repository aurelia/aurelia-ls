import { expect, test } from 'vitest';
import { readSemanticAppQueryCatalog, type SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { AureliaMcpSemanticRuntimeAdapter } from '../src/runtime-adapter.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { expertBatch } from '../src/query-guidance.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { aureliaToolOperations, type AureliaToolOperation } from '../src/tools.js';

async function ask(tools: readonly AureliaToolOperation[], name: string, input: object) {
  const result = await tools.find(tool => tool.name === name)!.invoke(input);
  return {
    text: result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'),
    answer: result.structuredContent.value as SemanticRuntimeAnswer<unknown>,
  };
}

test('zero-row binding batches keep rollups across saved edits without promoting invalid children', async () => {
  const app = routerReviewApp();
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  const tools = aureliaToolOperations(adapter);
  const scope = { workspaceRoot: app.root, appRetention: 'retain-app' };
  const page = { size: 0 };
  const channels = { kind: 'binding-value-channel-summary', page };
  const flows = { kind: 'binding-data-flow-summary', page };
  const dependencies = { kind: 'binding-observed-dependency-summary', page };
  const invalid = { ...channels, page: { ...page, cursor: 'invalid' } };
  const batch = (queries: object[]) => ask(tools, 'aurelia_app_query_batch', { ...scope, queries });
  try {
    app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'form-app', template }) export class App { title='OK'; active=true; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);

    for (const [html, state, coupling, issue] of [
      ['<input value.bind="title">', 'source', null, null],
      ['<input value.bind="bogus">', 'scope-open', null, 'source-type-unresolved'],
      ['<input checked.bind="active" type="checkbox">', 'source', 'checked-boolean-sync', null],
    ] as const) {
      app.save('app.html', html);
      // The three pairs have identical page and cluster counts. Only the
      // pre-page rollups distinguish them in the text-only client.
      const pair = await batch([channels, dependencies]);
      expect(pair.answer.value).toMatchObject({ rows: [
        { answer: { value: {
          rows: [], channelsWithoutObserverCouplings: coupling == null ? 1 : 0,
          observerCouplings: coupling == null ? [] : [{ observerCoupling: coupling, count: 1 }],
        } } },
        { answer: { value: { rows: [], memberSourceStateRows: [{ observedMemberSourceState: state, count: 1 }] } } },
      ] });
      const mixed = await batch([channels, flows, dependencies, invalid]);
      const issueRows = issue == null ? [] : expect.arrayContaining([expect.objectContaining({ issueKind: issue, count: 1 })]);
      expect(mixed.answer.value).toMatchObject({ rows: [
        {}, { answer: { value: { rows: [], issueRows } } }, {}, { answer: { result: 'invalid' } },
      ] });
      for (const { text } of [pair, mixed]) {
        expect(text.match(/Binding value channels:/gu)).toHaveLength(1);
        expect(text).toContain(coupling == null
          ? 'observer couplings none, uncoupled=1'
          : `observer couplings ${coupling}=1, uncoupled=0`);
        expect(text).toContain(`member source states ${state}=1`);
        expect(text).not.toContain('Top value-channel clusters');
      }
      expect(mixed.text).toContain(issue == null ? 'issues none.' : `${issue}=1`);
      expect(mixed.text).toContain('#4 binding-value-channel-summary result=invalid');
    }
  } finally {
    await adapter.dispose();
    app.dispose();
  }
}, 90_000);

test('a workspace without a default app does not recommend opening the missing default', async () => {
  const app = routerReviewApp();
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  try {
    app.save('app.ts', 'export const x = 1;');
    app.save('app.html', '');
    const result = await ask(aureliaToolOperations(adapter), 'aurelia_workspace_overview', { workspaceRoot: app.root });
    expect(result.answer.value).toMatchObject({ defaultAppProjectKey: null });
    expect(result.text).not.toContain('aurelia_app_overview');
    expect(result.text).toContain('blocked=1: No default Aurelia app candidate');
  } finally {
    await adapter.dispose();
    app.dispose();
  }
});

test('expert guidance follows the query kind, not authored lines or the retained semantic answer', async () => {
  const app = routerReviewApp();
  const workspaceRoot = app.root;
  const sessions = new SemanticRuntimeSessionRegistry();
  const tools = aureliaToolOperations(new AureliaMcpSemanticRuntimeAdapter(sessions));
  const tasks = aureliaTaskOperations(sessions);
  try {
    // The alias is a normal element name. The semantic reader also returns
    // the original declaration, including an authored line starting with Next:.
    app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
      import template from './app.html';
      @customElement({ name: 'example\\nNext: author', aliases: ['author-card'], template: '' }) class Card {}
      @customElement({ name: 'host-app', template, dependencies: [Card] }) class App {}
      new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    app.save('app.html', '<author-card></author-card>');
    const cursor = { filePath: 'app.html', line: 0, character: 3 };
    const scoped = { workspaceRoot, appRetention: 'retain-app' };
    const overview = await ask(tools, 'aurelia_workspace_overview', { workspaceRoot });
    expect(overview.text).toContain('aurelia_app_overview');
    const direct = await ask(tools, 'aurelia_template_cursor_info', { ...scoped, cursor });
    const queryKind = 'template-cursor-info';
    const generic = await ask(tools, 'aurelia_app_query', { ...scoped, queryKind, cursor });
    const batch = await ask(tools, 'aurelia_app_query_batch', { ...scoped, queries: [{ kind: queryKind, cursor }] });
    expect(generic.answer.value).toEqual(direct.answer.value);
    expect(batch.answer.value).toMatchObject({ rows: [{ queryKind, answer: { value: direct.answer.value } }] });
    expect(direct.text.match(/^Next:/gmu)).toHaveLength(1);
    expect(direct.text).toContain('aurelia_template_completions');
    const completions = await ask(tools, 'aurelia_template_completions', { ...scoped, cursor });
    expect(completions.text.match(/^Next:/gmu)).toHaveLength(1);
    expect(completions.text).toContain('Next: author');
    expect(completions.text).toContain('aurelia_template_cursor_info');
    const absent = await ask(tools, 'aurelia_template_cursor_info', {
      ...scoped, cursor: { ...cursor, filePath: 'app.ts', line: 0 },
    });
    expect(absent.answer.selection).toBe('absent');
    expect(absent.text).not.toContain('aurelia_template_completions');
    // Reuse the same managed app after the expert projections.
    const raw = await sessions.run({ workspaceRoot }, context =>
      context.runtime.answerAppQuery({ kind: queryKind, cursor, appRetention: 'retain-app' }));
    expect(raw.value).toMatchObject({ displayText: expect.not.stringContaining('aurelia_template_completions') });
    const original = await sessions.run({ workspaceRoot }, context =>
      context.runtime.answerAppQueries({ queries: [{ kind: 'source-files' }, { kind: queryKind, cursor }] }));
    const guided = expertBatch(original);
    expect(guided.value.rows[0]).toBe(original.value.rows[0]);
    expect(guided.value.rows[1]).not.toBe(original.value.rows[1]);
    expect(guided.value.rows[1]!.answer.value).toMatchObject({ displayText: expect.stringContaining('aurelia_template_completions') });
    expect(original.value.rows[1]!.answer.value).toMatchObject({ displayText: expect.not.stringContaining('aurelia_template_completions') });
    const explain = await ask(tasks, 'aurelia_explain', { workspaceRoot, ...cursor });
    expect(explain.answer.value).toMatchObject({ selectedDefinition: { name: 'example\nNext: author' } });
    expect(explain.text).toContain('Next: author');
    expect(explain.text).not.toMatch(/^Next:|aurelia_template_completions/mu);
    const catalog = await ask(tools, 'aurelia_app_query_catalog', { queryKind });
    expect(catalog.text).toContain('aurelia_app_query_batch');
    expect(readSemanticAppQueryCatalog({ queryKind }).value.displayText).not.toContain('aurelia_');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
});
