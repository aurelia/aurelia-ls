import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { materializeSemanticAppTemplateCompilerHandoffs, type RuntimeRegistrationRequirementReason } from '../src/template/browser-template.js';
import { routerReviewApp } from './support/router-review-app.js';

const start = `import { Aurelia, StandardConfiguration, customElement, customAttribute,
  watch as track, Watch } from '@aurelia/runtime-html';
import template from './app.html';`;
const mount = 'new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();';

async function handoff(root: string, target: 'rc2' | 'post-rc2-preview' = 'rc2') {
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  runtime.frameworkSupport.selectBuildCompilerTarget(target);
  try {
    const app = await runtime.openApp({
      analysisDepth: 'runtime-topology', includeAuthoringTemplates: false,
      includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
    });
    return materializeSemanticAppTemplateCompilerHandoffs({ app });
  } finally {
    runtime.sessionAnalysisCacheClear();
    runtime.retireWorkspaceIncarnation();
  }
}

test('preserves string parser inputs of controller owners, not raw method names, functions or unrelated classes', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p if.bind="ready" badge></p><empty-card></empty-card>');
  save('base.ts', `export class Base {
    static watches = [{ expression: 'baseName', callback: 'changed' }];
    changed() {}
  }`);
  save('app.ts', `${start}
    import { Base } from './base';
    @customAttribute({name:'badge', watches:[{expression:'ignored', callback:'redraw'}]})
    class Badge {
      @track('enabled ? a : b') redraw() {}
    }
    @customElement('empty-card') class Empty extends Base {}
    @customElement({ name: 'decoy', template: 'not admitted' })
    class Decoy { @track('broken.') never() {} }
    @customElement({ name: 'app-root', dependencies: [Empty, Badge], template,
      watches: [{expression:'  job.name  ', callback:'changed'}] })
    class App extends Base {
      static watches = [{expression: 2, callback: 'changed'}];
      @track('station') assigned() {}
      @track(vm => vm.computed) observe() {}
    }
    ${mount}`);
  try {
    const batch = await handoff(root);
    expect(batch.resources.every(resource => resource.state === 'exact')).toBe(true);
    expect(batch.runtimeRegistrationRequirements.resources.reasons).toEqual([]);
    const expressions = new Map(batch.watcherExpressions.map(entry => [entry.source, entry]));
    expect([...expressions.keys()].sort()).toEqual(['  job.name  ', 'baseName', 'enabled ? a : b', 'station']);
    expect(expressions.get('station')).toEqual({
      expressionType: 'IsProperty', source: 'station', value: { $kind: 'AccessScope', name: 'station', ancestor: 0 },
    });
    expect(expressions.get('  job.name  ')?.value).toMatchObject({
      $kind: 'AccessMember', name: 'name', object: { $kind: 'AccessScope', name: 'job' },
    });
    expect(expressions.get('enabled ? a : b')?.value).toMatchObject({ $kind: 'Conditional' });
  } finally { dispose(); }
}, 60_000);

test('the selected compiler world, not a syntax guess, decides if a watch is representable', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p>Ready</p>');
  save('app.ts', `${start}
    @customElement({ name: 'app-root', template })
    class App { @track('[new Entry]') changed() {} }
    ${mount}`);
  try {
    const baseline = await handoff(root);
    expect(baseline.watcherExpressions).toEqual([]);
    expect(baseline.runtimeRegistrationRequirements.resources.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'compiler-handoff-unavailable', summary: expect.stringContaining('[new Entry]'),
    }));
    const preview = await handoff(root, 'post-rc2-preview');
    expect(preview.watcherExpressions).toContainEqual(expect.objectContaining({
      expressionType: 'IsProperty', source: '[new Entry]', value: expect.objectContaining({ $kind: 'ArrayLiteral' }),
    }));
    expect(preview.runtimeRegistrationRequirements.resources.reasons).toEqual([]);
  } finally { dispose(); }
}, 60_000);

test('retains the cause of unresolved watch metadata instead of certifying an empty parser table', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p>Ready</p>');
  save('app.ts', `${start}
    declare function source(): string;
    const wrapped = (key: string) => track(key);
    class Base { @track('inherited') inheritedCallback() {} }
    @customElement('wrapped-card') class Wrapped { @wrapped('indirect') changed() {} }
    @customElement('getter-card') class Getter { static get watches() { return []; } }
    @customElement('base-card') class Child extends Base {}
    @customElement('key-card') class Key { @track('target') [source()]() {} }
    @customElement({name:'app-root',template,dependencies:[Wrapped, Getter, Child, Key]})
    class App {
      @track('broken.') malformed() {}
      @track(source()) unknown() {}
    }
    ${mount}`);
  try {
    const batch = await handoff(root);
    const all: readonly RuntimeRegistrationRequirementReason[] = batch.runtimeRegistrationRequirements.resources.reasons;
    const reasons = all
      .filter(reason => reason.reasonKind === 'compiler-handoff-unavailable').map(reason => reason.summary);
    for (const owner of ['wrapped-card', 'getter-card', 'base-card', 'key-card', 'app-root']) {
      expect(reasons).toContainEqual(expect.stringContaining(`controller watch for '${owner}'`));
    }
    expect(reasons).toContainEqual(expect.stringContaining('broken.'));
    expect(batch.watcherExpressions).toEqual([]);
  } finally { dispose(); }
}, 60_000);

test('programmatic watch publication cannot be closed by decorator evidence', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p>Ready</p>');
  save('app.ts', `${start}
    class App { static $au = { type: 'custom-element', name:'app-root',template }; changed() {} }
    Watch.add(App, { expression: 'dynamic', callback: 'changed' });
    ${mount}`);
  try {
    const batch = await handoff(root);
    expect(batch.runtimeRegistrationRequirements.resources.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'programmatic-use-open', summary: expect.stringContaining('Watch'),
    }));
  } finally { dispose(); }
}, 60_000);

test('a possible wrapped watch leaves ordinary element lookup closed but requires a general parser', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<main><owned-card></owned-card></main>');
  save('app.ts', `${start}
    const wrapped = key => track(key);
    @customElement({ name: 'owned-card', template:'<h2>Title</h2>' })
    class Card { @wrapped('station') apply() {} }
    @customElement({ name: 'app-root', dependencies:[Card], template })
    class App {}
    ${mount}`);
  try {
    const batch = await handoff(root);
    expect(batch.resources.map(row => [row.resourceName, row.state]).sort())
      .toEqual([['app-root', 'exact'], ['owned-card', 'exact']]);
    expect(batch.watcherExpressions).toEqual([]);
    expect(batch.runtimeRegistrationRequirements.resources.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'compiler-handoff-unavailable', summary: expect.stringContaining("controller watch for 'owned-card'"),
    }));
  } finally { dispose(); }
}, 60_000);

test('uses the computed static key at class creation, including inherited shadowing and disjoint symbols', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p>Ready</p>');
  const app = (field: string) => `${start}
    class Base { static watches = [{ expression: 'baseName', callback: 'changed' }]; changed() {} }
    let slot = 'watches';
    declare function unknown(): string;
    @customElement({ name: 'app-root', template })
    class App extends Base { ${field} }
    slot = 'other';
    ${mount}`;
  try {
    for (const [field, expected] of [
      ["static ['watches'] = [{ expression: 'station', callback: 'changed' }];", 'station'],
      ["static [slot] = [{ expression: 'atCreation', callback: 'changed' }];", 'atCreation'],
    ]) {
      save('app.ts', app(field));
      const batch = await handoff(root);
      expect(batch.runtimeRegistrationRequirements.resources.reasons, field).toEqual([]);
      expect([...new Set(batch.watcherExpressions.map(entry => entry.source))], field).toEqual([expected]);
    }
    // Other definition fields can still have their own open seams. Only the
    // string watch slot is known to be disjoint from this library symbol.
    save('app.ts', app("static [Symbol.toStringTag] = 'watches';"));
    const disjoint = await handoff(root);
    expect([...new Set(disjoint.watcherExpressions.map(entry => entry.source))]).toEqual(['baseName']);
    expect(disjoint.runtimeRegistrationRequirements.resources.reasons).not.toContainEqual(expect.objectContaining({
      summary: expect.stringContaining("controller watch for 'app-root'"),
    }));
    save('app.ts', app('static [unknown()] = [];'));
    const uncertain = await handoff(root);
    expect(uncertain.watcherExpressions).toEqual([]);
    expect(uncertain.runtimeRegistrationRequirements.resources.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'compiler-handoff-unavailable', summary: expect.stringContaining('watch metadata is unresolved'),
    }));
  } finally { dispose(); }
}, 60_000);
