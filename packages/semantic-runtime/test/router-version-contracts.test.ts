import ts from 'typescript';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { collectImperativeNavigation } from '../src/router/imperative.js';
import { imperativeContractObservation, readImperativeCallContract } from '../src/router/imperative-contract-observations.js';
import { declarations, linkedRouterReviewApp } from './support/router-review-app.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';

// The published RC.0 overload consumes traversal in position 3. RC.1
// inserted parentRoutePath there (#2355). In a real parent/child tree,
// moving true changes the path from bookings/seat(id=24) to bookings/seats/24.
test('instruction creation and explicit load overrides have versioned contracts, not navigation or edit authority', async () => {
  const app = linkedRouterReviewApp();
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  enter() {
    this.router.createViewportInstructions('two', null);
    this.router.createViewportInstructions('third', null, true);
    this.router.createViewportInstructions('parent', null, 'desk');
    this.router.createViewportInstructions('absent', null, null);
    this.router.createViewportInstructions('fourth', null, null, true);
    this.router.createViewportInstructions('both', null, 'desk', true);
    this.router.load('replace', { transitionPlan: 'replace', queryParams: { ref: 'desk' } });
    this.router.load('invoke', { 'transitionPlan': 'invoke-lifecycles' });
    this.router.load('none', { transitionPlan: 'none' });
    this.router.load('query', { queryParams: { ref: 'desk' } });
    this.router.load('open', { transitionPlan: 'replace', ...other });
    this.router.load('optional', { queryParams?: { ref: 'desk' } });
    this.router.load('nested', { queryParams: { ref!: 'desk' } });
    this.router.load('unfinished', { queryParams: { ref: 'desk' } }    ;
    const fake = { load(path: string, options: object) {} };
    fake.load('local', { transitionPlan: 'replace' });
  }
}`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const opened = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = collectImperativeNavigation(runtime.workspace.store, opened.emission);
    const get = (name: string) => rows.find(row => row.text === "'" + name + "'")!;
    expect(get('third'), get('third')?.reason ?? '').toMatchObject({ ownership: 'router', operation: 'createViewportInstructions' });
    const at = (name: string, activeProfile: typeof rc0 | typeof rc1 | typeof rc2 | null) =>
      imperativeContractObservation(get(name), { activeProfile, registrationProblem: null });
    const value = (name: string, profile: typeof rc0 | typeof rc1 | typeof rc2) => {
      const result = at(name, profile);
      if (!result || typeof result === 'string') throw new Error(`${name}: no contract at ${profile}`);
      return result.value;
    };
    expect(value('two', rc0)).toContain('options may be last');
    expect(value('two', rc1)).toContain('requires a parent path or null');
    expect(value('third', rc0)).toContain('true after options requests child traversal');
    expect(value('third', rc1)).toContain('true in position 4');
    expect(value('parent', rc0)).toContain('nonempty string');
    expect(value('parent', rc1)).toContain('No child traversal');
    expect(value('absent', rc0)).toContain('no parent path slot');
    expect(value('absent', rc1)).toContain('parent path or null follows options');
    expect(value('fourth', rc0)).toContain('No child traversal');
    expect(value('fourth', rc1)).toContain('true after the parent path');
    expect(value('both', rc0)).toContain('nonempty string');
    expect(value('both', rc2)).toContain('true after the parent path');

    // With only the query changing, #2369 makes an explicit override
    // precede the same-path/params skip. 'none' is not a transition.
    expect(value('replace', rc0)).toContain('skip replacement');
    expect(value('replace', rc1)).toContain('replace the component');
    expect(value('invoke', rc0)).toContain('skip replacement');
    expect(value('invoke', rc2)).toContain('invoke lifecycle hooks');
    expect(value('none', rc0)).toBe(value('none', rc2));
    for (const name of ['two', 'third', 'parent', 'absent', 'fourth', 'both', 'replace', 'invoke', 'none']) {
      expect(value(name, rc1)).toBe(value(name, rc2));
    }
    expect(at('local', rc2)).toBeNull();
    expect(at('query', rc2)).toBeNull();
    expect(typeof at('replace', null)).toBe('string');
    expect(imperativeContractObservation(get('third'), { activeProfile: rc2, registrationProblem: 'split runtime' })).toBe('split runtime');
    expect(get('replace')).toMatchObject({ context: 'unknown', reason: expect.stringContaining('navigation options') });
    expect(get('fourth').context).toBe('unknown');
    for (const name of ['unfinished', 'optional', 'nested']) expect(get(name).queryParams, name).toBeUndefined();
    expect(get('query').queryParams).toEqual({ ref: 'desk' });

    const report = runtime.frameworkReport({ projectKey: opened.emission.project.projectKey, compareTo: rc0 }).value;
    const changeAt = (name: string) => report.changes.find(row => row.start === get(name).source.start);
    expect(changeAt('third')).toMatchObject({
      rule: 'router.eager-loading', before: expect.stringContaining('true in position 4'),
      after: expect.stringContaining('true after options requests child traversal'),
    });
    expect(changeAt('replace')).toMatchObject({
      rule: 'router.context', before: expect.stringContaining('replace the component'),
      after: expect.stringContaining('skip replacement'),
    });
    expect(changeAt('none')).toBeUndefined();
    expect(changeAt('local')).toBeUndefined();
    expect(report.active.observations.find(row => row.start === get('open').source.start && row.rule === 'router.context')?.state)
      .toBe('unknown');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('option evidence rejects conflicting, open and malformed calls independently of nearby complete calls', () => {
  const lines = [
    "r.load('duplicate', {transitionPlan: 'replace', transitionPlan: 'none'})",
    "r.load('computed', {transitionPlan: 'replace', [key]: 'none'})",
    "r.load('spread', {transitionPlan: 'replace', ...other})",
    "r.load('prototype', {__proto__: null, transitionPlan: 'replace'})",
    "r.load('getter', {get transitionPlan() { throw new Error('not executed'); }})",
    "r.load('value', {transitionPlan: plan})",
    "r.load('optional', {transitionPlan?: 'replace'})",
    "r.load('definite', {transitionPlan!: 'replace'})",
    "r.load('readonly', {readonly transitionPlan: 'replace'})",
    "r.load('optional-query', {transitionPlan: 'replace', queryParams: {ref?: 'desk'}})",
    "r.load('invalid', {transitionPlan: 'refresh'})",
    "r.load('bag', {transitionPlan: 'replace', queryParams: {a: 'one', a: 'two'}})",
    "r.load('comma', {transitionPlan: 'replace' queryParams: {x:'1'}})",
    "r.load('incomplete', {transitionPlan: 'replace'}    ",
    "r.createViewportInstructions('short')",
    "r.createViewportInstructions('path', null, variable)",
    "r.createViewportInstructions('flag', null, null, flag)",
    "r.createViewportInstructions('too-many', null, null, true, true)",
    "r.createViewportInstructions('spread', ...args)",
    "r.createViewportInstructions('syntax', null null, true)",
    "r.createViewportInstructions('unclosed', null, true    ",
    "r.load('healthy', {transitionPlan: 'replace'})",
  ];
  const file = ts.createSourceFile('checks.ts', lines.join(';\n'), ts.ScriptTarget.Latest, true);
  const reads = file.statements.map(statement => {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) throw new Error(statement.getText());
    const method = statement.expression.expression;
    if (!ts.isPropertyAccessExpression(method)) throw new Error(method.getText());
    return readImperativeCallContract(statement.expression, method.name.text);
  });
  expect(reads).toHaveLength(lines.length);
  for (const [i, read] of reads.slice(0, -1).entries()) expect(read?.kind, lines[i]).toBe('open');
  expect(reads.at(-1)).toEqual({ kind: 'override', plan: 'replace' });
});
