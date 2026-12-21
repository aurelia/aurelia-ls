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

test('task binding targets point to their own file without moving expression warnings onto the name', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const tasks = aureliaTaskOperations(sessions);
  const expert = aureliaToolOperations(new AureliaMcpSemanticRuntimeAdapter(sessions));
  const workspaceRoot = app.root;
  const filePath = 'app.html';
  const markup = '<select value.bind="selected"><option value.bind="item.id">Pick</option></select>'
    + '<option value.bind="label">Text</option><input title="private" disabled>';
  const explain = (token: string, delta = 0) => ask(tasks, 'aurelia_explain', {
    workspaceRoot, filePath, line: 0, character: markup.indexOf(token) + delta,
  });
  try {
    app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'form-app', template }) export class App { selected = 1; item = { id: 2 }; label='Text'; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    app.save(filePath, markup);
    const option = 'value.bind="item.id"';
    const target = await explain(option, 2);
    const command = await explain(option, 7);
    const peer = await explain('value.bind="label"', 2);
    for (const [result, expression] of [[target, 'item.id'], [command, 'item.id'], [peer, 'label']] as const) {
      const start = markup.indexOf(expression);
      expect(result.answer.value).toMatchObject({
        diagnosticCount: 0,
        attributeValueSource: { path: filePath, start, end: start + expression.length },
        checkCall: { name: 'aurelia_check', arguments: { workspaceRoot, projectKey: expect.any(String) } },
      });
      expect(result.text).toContain(`app.html@${start}..${start + expression.length}`);
      expect(result.text).not.toContain(expression);
    }
    for (const token of ['title=', 'disabled']) {
      const result = await explain(token, 2);
      expect(result.text).not.toMatch(/Check call:|private/u);
      expect(result.answer.value).not.toHaveProperty('checkCall');
    }
    const call = JSON.parse(target.text.match(/^Check call: (.+)$/mu)![1]!);
    expect(target.answer.value).toMatchObject({ checkCall: call });
    const check = (page?: object) => ask(tasks, call.name, { ...call.arguments, page });
    const direct = await check();
    expect(direct.answer.page).toMatchObject({ totalRows: 1, returnedRows: 1 });
    const id = await explain('item.id', 6);
    const select = await explain('selected', 3);
    // The option can accept a number. Only the select's write back to the
    // numeric field is unsafe; do not move that warning to the option.
    expect(id.answer.value).toMatchObject({ diagnosticCount: 0, diagnostics: [] });
    const warning = /select.*text.*selected.*number/iu;
    expect(select.answer.value).toMatchObject({
      diagnosticCount: 1, diagnostics: [expect.objectContaining({ summary: expect.stringMatching(warning) })],
    });
    expect(select.answer.value).not.toHaveProperty('checkCall');
    expect(select.text).toMatch(warning);
    expect(direct.text.split(warning)).toHaveLength(2);
    expect(direct.text).not.toMatch(/Samples:|diagnostic-overview|aurelia_diagnostic_overview/u);
    expect(direct.answer.value).toMatchObject({ displayText: expect.not.stringMatching(/Samples:|Next:/u), nextCall: null });
    const zero = await check({ size: 0 });
    expect(zero.answer.value).toMatchObject({ rows: [], nextCall: { name: call.name } });
    expect(zero.text).toMatch(/Severity \(all diagnostic rows\):/u);
    const raw = await ask(expert, 'aurelia_app_diagnostics', { workspaceRoot, sourceFile: { filePath } });
    expect(raw.text).toContain('aurelia_diagnostic_overview');
    expect(raw.text).toMatch(warning);
    expect(raw.text).not.toContain('Samples:');
    for (const result of [id, select, direct, raw]) expect(result.text).not.toMatch(/astAssign/u);

    // Exercise paging with an independent problem, not a second complaint
    // about the very same binding.
    app.save(filePath, markup + '<p>${missingTitle}</p>');
    const first = await check({ size: 1 });
    expect(first.answer.page).toMatchObject({ totalRows: 2, returnedRows: 1 });
    const next = JSON.parse(first.text.match(/^Next call: (.+)$/mu)![1]!);
    expect(first.answer.value).toMatchObject({ nextCall: next });
    const second = await ask(tasks, next.name, next.arguments);
    expect(second.answer).toMatchObject({ result: 'answered', value: { nextCall: null } });
    expect(second.text).not.toMatch(/Next call:|diagnostic-overview/u);
    expect([first.text, second.text].some(text => text.includes('missingTitle'))).toBe(true);
    app.save(filePath, markup.replace(option, 'model.bind="item.id"'));
    const stale = await ask(tasks, next.name, next.arguments);
    expect(stale.answer.result).toBe('invalid');
    expect(stale.text).not.toMatch(/Next call:|missingTitle/u);
    expect(stale.text).not.toMatch(warning);
    expect((await check()).answer.page).toMatchObject({ totalRows: 0 });
    app.save(filePath, '<input value.bind="">');
    const empty = await ask(tasks, 'aurelia_explain', { workspaceRoot, filePath, line: 0, character: 9 });
    expect(empty.answer.value).not.toHaveProperty('checkCall');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);

test('explain follows the checked binding, not the nearby model or another read of the property', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const tools = aureliaTaskOperations(sessions);
  const filePath = 'app.html';
  const source = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'alerts-form', template })
export class App {
  area = 1;
  selected = [2];
  same(a: number, b: number) { return a === b; }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
  const markup = '<input type="checkbox" model.bind="area" matcher.bind="same" checked.bind="selected">'
    + '<p>${selected.length}</p>';
  const explain = (offset: number) => ask(tools, 'aurelia_explain', { workspaceRoot: app.root, filePath, offset });
  const at = (text: string) => markup.indexOf(text) + 1;
  try {
    app.save('app.ts', source);
    app.save(filePath, markup);
    const binding = await explain(at('checked'));
    const member = await explain(at('selected'));
    for (const result of [binding, member]) {
      expect(result.answer.value).toMatchObject({
        diagnosticCount: 0,
        formWrite: {
          control: 'checkbox', direction: 'two-way', effect: 'array-membership', setter: 'bypassed',
          sourceName: 'selected', matcher: 'custom',
          valueSource: { path: filePath, start: markup.indexOf('area') },
          matcherSource: { path: filePath, start: markup.indexOf('same') },
          declarationSource: { path: 'app.ts', start: source.indexOf('selected') },
        },
      });
      expect(result.text).toMatch(/in place|membership/iu);
      expect(result.text).toContain('Matcher same: app.html@');
      expect(result.text).toContain('Supplied value area: app.html@');
      expect(result.text).toContain('Bound property: app.ts@');
    }
    for (const offset of [at('area'), at('same'), at('selected.length')]) {
      expect((await explain(offset)).answer.value).not.toHaveProperty('formWrite');
    }
    app.save(filePath, markup.replace('checked.bind', 'checked.to-view'));
    const display = await explain(at('checked'));
    expect(display.answer.value).toMatchObject({ formWrite: { direction: 'source-to-target', effect: 'none' } });
    expect(display.text).not.toMatch(/in place|membership/iu);
    app.save(filePath, markup);
    expect((await explain(at('checked'))).answer.value).toMatchObject({ formWrite: { effect: 'array-membership' } });
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);

test('explain distinguishes the collection getter from the setter, and the control type from the converted write', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const tasks = aureliaTaskOperations(sessions);
  const source = `import { Aurelia, StandardConfiguration, customElement, valueConverter } from '@aurelia/runtime-html';
import template from './app.html';
@valueConverter('minutes') class Minutes {
  toView(n: number) { return String(n); }
  fromView(v: string) { return Number(v); }
}
@customElement({ name: 'alerts-form', template, dependencies: [Minutes] })
export class App {
  lead = 15;
  enabled = false;
  get selected() { return ['summary']; }
  set selected(value: string[]) { this.enabled = true; }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
  const markup = '<input type="checkbox" value="summary" checked.bind="selected">'
    + '<select value.bind="lead | minutes"><option value="30">Half hour</option></select>';
  const explain = (token: string) => ask(tasks, 'aurelia_explain', {
    workspaceRoot: app.root, filePath: 'app.html', offset: markup.indexOf(token) + 1,
  });
  try {
    app.save('app.ts', source);
    app.save('app.html', markup);
    const box = await explain('selected');
    const getter = source.indexOf('get selected') + 4;
    const setter = source.indexOf('set selected') + 4;
    expect(box.answer.value).toMatchObject({
      formWrite: {
        effect: 'array-membership', setter: 'bypassed',
        getterSource: { path: 'app.ts', start: getter }, setterSource: { path: 'app.ts', start: setter },
      },
    });
    expect(box.text).toContain(`Getter: app.ts@${getter}..`);
    expect(box.text).toContain(`Setter: app.ts@${setter}..`);
    expect(box.text).not.toContain('Write type:');
    const select = await explain('lead');
    expect(select.answer.value).toMatchObject({
      formWrite: {
        effect: 'assignment', converters: ['minutes'], fromView: 'present', controlText: true,
        writeType: 'number', destinationType: 'number',
        fromViewSource: { path: 'app.ts', start: source.indexOf('fromView') },
      },
    });
    expect(select.text).toContain('Control: text. Write type: number. Property type: number.');
    expect(select.text).toContain('fromView: app.ts@');

    // Same option labels and the same template. Only the reverse method
    // disappears. Its former link must not survive in the saved session.
    app.save('app.ts', source.replace('fromView(v:', 'parse(v:'));
    const unchangedTemplate = await explain('lead');
    expect(unchangedTemplate.answer.value).toMatchObject({
      formWrite: { fromView: 'absent', textWrite: true, destinationType: 'number', mismatch: true },
    });
    expect(unchangedTemplate.text).not.toContain('fromView: app.ts@');
    expect(unchangedTemplate.text).not.toContain('Write type:');
    expect(unchangedTemplate.text).not.toContain("Check the converter's fromView result");
    expect(unchangedTemplate.text).toContain('has no fromView');
    app.save('app.ts', source);
    expect((await explain('lead')).text).toContain('fromView: app.ts@');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);

test('explaining one shared target does not pick the value context of a particular owner', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  try {
    app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'first-card', template }) export class One { label = 1; }
@customElement({ name: 'second-card', template }) export class Two { label = 'Text'; }
@customElement({ name: 'form-app', template: '<first-card></first-card><second-card></second-card>', dependencies: [One, Two] })
export class App {}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    app.save('app.html', '<input value.bind="label">');
    const result = await ask(aureliaTaskOperations(sessions), 'aurelia_explain', {
      workspaceRoot: app.root, filePath: 'app.html', line: 0, character: 9,
    });
    expect(result.answer.value).toMatchObject({ ownerCount: 2 });
    expect(result.answer.value).not.toHaveProperty('checkCall');
    expect(result.text).toContain('Multiple template owners: 2');
    expect(result.text).not.toContain('Check call:');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
});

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
