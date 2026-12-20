import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { collectImperativeNavigation } from '../src/router/imperative.js';
import { imperativeContractObservations, readImperativeCallContract } from '../src/router/imperative-contract-observations.js';
import { copiedRouterReviewApp, declarations, linkedRouterReviewApp } from './support/router-review-app.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';

function singleContract(...args: Parameters<typeof imperativeContractObservations>) {
  const rows = imperativeContractObservations(...args);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0]?.result ?? null;
}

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
    expect(get('third'), get('third')?.reason ?? '').toMatchObject({
      ownership: 'router', operation: 'createViewportInstructions', callContract: { declaredOverloads: 'fourth-true' },
    });
    const at = (name: string, activeProfile: typeof rc0 | typeof rc1 | typeof rc2 | null) =>
      singleContract(get(name), { activeProfile, registrationProblem: null });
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
    expect(singleContract(get('third'), { activeProfile: rc2, registrationProblem: 'split runtime' })).toBe('split runtime');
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

test('installed traversal claims need both resolved overloads; a release comparison stays hypothetical', async () => {
  const app = copiedRouterReviewApp();
  const declaration = path.join(app.router, 'dist/types/router.d.ts');
  const published = readFileSync(declaration, 'utf8');
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  enter() {
    this.router['createViewportInstructions']('reports', null, true);
    this.router.load('reports', { transitionPlan: 'replace' });
  }
}`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    const read = () => runtime.frameworkReport({ projectKey, compareTo: rc0 }).value;
    const tree = 'router.eager-loading';
    const original = read();
    expect(original.changes.find(row => row.rule === tree)?.before).toContain('position 4');
    const earlier = published.replaceAll(', parentRoutePath: string | null', '')
      .replaceAll('readonly NavigationInstruction[]', 'NavigationInstruction[]');
    const independent = published.replace('traverseChildren: true', 'traverseChildren: boolean, resolveLazyRoutes?: boolean');
    for (const text of [
      earlier,
      independent,
      published.replace(/^\s*createViewportInstructions\(.*$/gm, ''),
      published.replace(', parentRoutePath: string | null', ''),
      published.replace('traverseChildren: true', 'traverseChildren: boolean'),
      published.replace(/(createViewportInstructions\(instructionOrInstructions: )[^,]+/, '$1number'),
      published.replaceAll('parentRoutePath: string | null', 'parentRoutePath: boolean'),
    ]) {
      expect(text).not.toBe(published);
      writeFileSync(declaration, text);
      const review = read();
      expect(review.active.observations.find(row => row.rule === tree)).toMatchObject({
        state: 'unknown', value: expect.stringContaining('overloads'),
      });
      expect(review.proposed?.observations.find(row => row.rule === tree)).toMatchObject({
        state: 'known', value: expect.stringContaining('requests child traversal'),
      });
      expect(review.changes.some(row => row.rule === tree)).toBe(false);
      expect(review.unchanged.some(row => row.rule === tree)).toBe(false);
      expect(review.changes.some(row => row.rule === 'router.context')).toBe(true);
      if (text === earlier || text === independent) {
        const opened = await runtime.openApp({ analysisDepth: 'binding-observation' });
        const call = collectImperativeNavigation(runtime.workspace.store, opened.emission)
          .find(row => row.operation === 'createViewportInstructions')!;
        const activeProfile = text === earlier ? rc0 : FREEZE_PROFILE;
        const installed = singleContract(call, { activeProfile, registrationProblem: null }, true);
        expect(installed).toEqual({ value: expect.stringContaining(text === earlier ? 'true after options' : 'true in position 4') });
      }
    }
    writeFileSync(declaration, published);
    expect(read().changes).toEqual(original.changes);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('only the frozen public overload lets a caller set child traversal and lazy resolution independently', async () => {
  const app = linkedRouterReviewApp();
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  enter() {
    this.router.createViewportInstructions('wait', null, null, false, true);
    this.router.createViewportInstructions('generate', null, 'desk', true, false);
    this.router.createViewportInstructions('skip', null, null, false);
    this.router.createViewportInstructions('traverse', null, null, true);
    this.router.createViewportInstructions('open', null, null, false, this.allow);
  }
}`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const report = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    const at = (name: string) => script.indexOf("'" + name + "'");
    const changeAt = (name: string) => report.changes.find(row => row.start === at(name));
    for (const name of ['wait', 'generate', 'skip']) {
      expect(changeAt(name)).toMatchObject({
        rule: 'router.eager-loading', before: expect.stringContaining('no fifth argument'),
      });
    }
    expect(changeAt('wait')?.after).toContain('no child traversal requested; may wait');
    expect(changeAt('generate')?.after).toContain('child traversal requested; no waiting');
    expect(changeAt('skip')?.after).toContain('no child traversal requested; no waiting');
    expect(report.unchanged.some(row => row.start === at('traverse'))).toBe(true);
    expect(report.proposed?.observations.find(row => row.start === at('open'))?.state).toBe('unknown');

    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
    const frozen = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      const key = frozen.workspace.projects[0]!.projectKey;
      const reverse = frozen.frameworkReport({ projectKey: key, compareTo: rc2 }).value;
      const wait = reverse.changes.find(row => row.start === at('wait'));
      expect(wait?.before).toEqual(changeAt('wait')?.after);
      expect(wait?.after).toEqual(changeAt('wait')?.before);
      expect(frozen.frameworkReport({ projectKey: key, compareTo: FREEZE_PROFILE }).value.changes).toHaveLength(0);
    } finally { frozen.retireWorkspaceIncarnation(); }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

// #2591: writing caller data and preserving managed data at startup landed
// separately. In a real browser, after a load to /account the release entry
// had no booking; the freeze had it both before and after a reload.
test('history writes and reloads are separate conditional observations, not proof of a load', async () => {
  const app = linkedRouterReviewApp();
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  enter() {
    this.router.load('/reports', { state: { booking: 'FM-9' } });
    this.router.load('reports', { historyStrategy: 'replace', state: { source: 'menu' }, transitionPlan: 'replace' });
    this.router.load('archive', { historyStrategy: 'none', state: { source: 'archive' } });
    this.router.load('dynamic', { state: this.data });
    this.router.load('spread', { state: { a: 'b' }, ...others });
    this.router.load('reserved', { state: { 'au-nav-id': '2' } });
    this.router.load('custom', { historyStrategy: () => 'push', state: { ref: 'inside' } });
    this.router.load('empty', { state: {} });
    const fake = { load(target: string, options: object) {} };
    fake.load('local', { state: { ref: 'outside' } });
  }
}`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const opened = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const report = runtime.frameworkReport({ projectKey: opened.emission.project.projectKey, compareTo: FREEZE_PROFILE }).value;
    const at = (name: string) => script.indexOf(".load('" + name + "'") + '.load('.length;
    const changeAt = (name: string, rule: string) => report.changes.find(row => row.start === at(name) && row.rule === rule);
    for (const [target, strategy] of [['/reports', 'push'], ['reports', 'replace']] as const) {
      expect(changeAt(target, 'router.navigation-state')).toMatchObject({
        before: expect.stringContaining(strategy + ' ignores the state option'),
        after: expect.stringContaining(strategy + ' copies the state option'),
      });
      expect(changeAt(target, 'router.reload-state')).toMatchObject({
        before: expect.stringContaining('just a new au-nav-id'), after: expect.stringContaining('NavigationStartEvent.managedState'),
      });
      for (const side of [report.active, report.proposed!]) {
        const rows = side.observations.filter(row => row.start === at(target));
        expect(rows.find(row => row.rule === 'router.path-normalization')?.state).toBe('unknown');
        expect(rows.some(row => row.value.includes('FM-9'))).toBe(false);
      }
    }
    expect(report.unchanged.some(row => row.start === at('reports') && row.rule === 'router.context')).toBe(true);
    expect(report.unchanged.some(row => row.start === at('archive') && row.rule === 'router.navigation-state')).toBe(true);
    expect(report.changes.some(row => row.start === at('archive'))).toBe(false);
    for (const target of ['dynamic', 'spread', 'reserved', 'custom', 'empty']) {
      expect(report.active.observations.find(row => row.rule === 'router.navigation-state' && row.start === at(target))?.state)
        .toBe('unknown');
      expect(report.changes.some(row => row.start === at(target))).toBe(false);
    }
    expect(report.active.observations.some(row => row.start === at('local'))).toBe(false);

    const call = collectImperativeNavigation(runtime.workspace.store, opened.emission).find(row => row.source.start === at('/reports'))!;
    expect(call.context).toBe('unknown');
    for (const activeProfile of ['redesign-2595', 'redesign-2595-a46dfd2565'] as const) {
      const options = { activeProfile, registrationProblem: null, linkOptionsClosed: true, historyStrategy: 'push' };
      expect(imperativeContractObservations(call, options)).toMatchObject([
        { rule: 'router.navigation-state', result: { value: expect.stringContaining('copies the state option') } },
        { rule: 'router.reload-state', result: { value: expect.stringContaining('just a new au-nav-id') } },
      ]);
      expect(singleContract(call, { ...options, historyStrategy: 'none' })).toMatchObject({ value: expect.stringContaining('no browser history') });
      expect(typeof singleContract(call, { ...options, historyStrategy: null })).toBe('string');
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

// #2589, context-transition-options.spec.ts: only a navigation from a child
// context could pick up an earlier plan and leak it to ancestors or siblings.
test('load transition plans distinguish routed context from the same owner calling the root', async () => {
  const app = linkedRouterReviewApp();
  const script = `import { resolve } from '@aurelia/kernel';
import { IContextRouter, IRouteContext, IRouter } from '@aurelia/router';
` + declarations.replace('@route({routes:[', `@route({routes:[{path:'items/:id', component:Item}]})
@customElement({name:'route-host',template:'<au-viewport></au-viewport>'})
class Section {
  local = resolve(IContextRouter);
  router = resolve(IRouter);
  context = resolve(IRouteContext);
  enter() {
    this.local.load('items/1', { transitionPlan: 'replace' });
    this.router.load('items/2', { context: this, transitionPlan: 'invoke-lifecycles' });
    this.router.load('items/3', { context: this.context, transitionPlan: 'none' });
    this.router.load('items/4', { transitionPlan: 'replace' });
    this.local.load('items/5', { transitionPlan: 'replace', context: null });
    this.local.load('../items/6', { transitionPlan: 'replace' });
    this.router.load('items/7', { transitionPlan: 'replace', context: this.other });
  }
}
@route({routes:[{path:'section', component:Section},`);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const report = runtime.frameworkReport({ projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: FREEZE_PROFILE }).value;
    const at = (n: number) => script.indexOf((n === 6 ? "'../" : "'") + 'items/' + n + "'");
    for (const n of [1, 2, 3]) {
      expect(report.changes.find(row => row.start === at(n) && row.rule === 'router.contextual-transition'), String(n)).toMatchObject({
        before: expect.stringContaining('previous plan'), after: expect.stringContaining('uses its own plan'),
        placement: { label: 'App /section' },
      });
    }
    for (const n of [4, 5]) {
      expect(report.unchanged.some(row => row.start === at(n) && row.rule === 'router.context'), String(n)).toBe(true);
      expect(report.changes.some(row => row.start === at(n))).toBe(false);
    }
    for (const n of [6, 7]) {
      expect(report.active.observations.some(row => row.start === at(n) && row.state === 'unknown'
        && row.value.includes('transitionPlan')), String(n)).toBe(true);
      expect(report.changes.some(row => row.start === at(n))).toBe(false);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('JavaScript receiver inference can confirm traversal, but an any annotation alone cannot', async () => {
  const app = linkedRouterReviewApp();
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], allowJs: true },
  }));
  app.save('actions.js', `
    import { resolve } from '@aurelia/kernel';
    import { IRouter } from '@aurelia/router';
    export class Actions {
      router = resolve(IRouter);
      /** @type {any} */
      opaque = resolve(IRouter);
      prepare() {
        this.router.createViewportInstructions('inferred', null);
        this.opaque.createViewportInstructions('unknown', null);
      }
    }
  `);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const opened = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const calls = collectImperativeNavigation(runtime.workspace.store, opened.emission);
    const check = (text: string) => {
      const row = calls.find(call => call.text === text)!;
      expect(row?.ownership).toBe('router');
      return singleContract(row, { activeProfile: rc2, registrationProblem: null }, true);
    };
    expect(check("'inferred'")).toEqual({ value: expect.stringContaining('parent path') });
    expect(check("'unknown'")).toEqual(expect.stringContaining('overloads'));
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
    "r.load('duplicate-state', {state: {abc:'ok'}, state: {xyz:'bad'}})",
    "r.load('spread-state', {state: {...rest}})",
    "r.load('computed-state', {state: {[key]:'value'}})",
    "r.load('incomplete-state', {state: {source:'menu' key:'other'}})",
    "r.load('prototype-state', {state: {__proto__:'bad'}})",
    "r.load('non-string-state', {state: {booking:42}})",
    "r.load('wrong-strategy', {state: {source:'menu'}, historyStrategy: 'append'})",
    "r.createViewportInstructions('short')",
    "r.createViewportInstructions('path', null, variable)",
    "r.createViewportInstructions('flag', null, null, flag)",
    "r.createViewportInstructions('unresolved-fifth', null, null, true, flag)",
    "r.createViewportInstructions('wrong-fifth', null, null, true, 'false')",
    "r.createViewportInstructions('too-many', null, null, true, true, true)",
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
  expect(reads.at(-1)).toMatchObject({ kind: 'load', plan: 'replace' });
});
