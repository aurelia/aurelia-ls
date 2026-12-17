import { expect, test } from 'vitest';
import type {
  SemanticComputedObserverObservedDependenciesResult,
  SemanticRuntimeExpressionAccessUseResult,
} from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { routerReviewApp } from './support/router-review-app.js';

const projectKey = 'panel';
const panel = (fields: string, extra = '') => `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { computed } from '@aurelia/runtime';
import template from './app.html';
class BasePanel { #state = 0; }
${extra}
@customElement({ name: 'demo-panel', template })
export class DemoPanel extends BasePanel {
  ${fields}
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: DemoPanel }).start();`;

test('a change confined to lexical private names cannot break or hide a navigation inventory', async () => {
  const { root, save, dispose } = routerReviewApp();
  const setChild = (key: string) => save('app.ts', panel(`${key} = 1; title = 'Hi';`));
  setChild('#other');
  save('app.html', '<a load="shelf">${title}</a>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ projectKey, rootDir: root }] });
  const inventory = (size: number) => runtime.routerMigration({ projectKey, target: LATEST_ROUTER_MIGRATION_TARGET,
    page: { size }, inquiryProfile: 'lsp-cursor' });
  const check = () => {
    const answer = inventory(5);
    expect(answer.coverage).toBe('complete');
    expect(answer.value.totals).toMatchObject({ rows: 1, sites: 1, template: 1, notOurs: 1 });
    expect(answer.value.rows).toMatchObject([{ owner: 'DemoPanel', status: 'not-ours', text: 'load="shelf"' }]);
    return answer.value.revision;
  };
  try {
    const initial = check();
    const old = await runtime.openApp({ projectKey });
    setChild('#state');
    expect(old.isCurrent()).toBe(false);
    const collision = check();
    expect(collision).not.toBe(initial);
    expect(check()).toBe(collision);
    expect(inventory(0).value).toMatchObject({ revision: collision, totals: { rows: 1 }, rows: [] });
    runtime.clearAnalysisCache();
    expect(check()).toBe(collision);
    setChild('#other');
    expect(check()).toBe(initial);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('keeps authored private reads but binds only the public string property in a template', async () => {
  const { root, save, dispose } = routerReviewApp();
  const script = panel(`#state = 1;
  '#state' = 2;
  @computed('$this["#state"]') get title() { return this.#state + this['#state']; }`);
  const markup = '<span>${title} ${$this[\'#state\']}</span>';
  save('app.ts', script);
  save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const { rows } = app.ask({ kind: 'runtime-expression-access-uses', detail: 'handles', page: { size: 100 } })
      .value as SemanticRuntimeExpressionAccessUseResult;
    const target = (path: string, start: number) => {
      const row = rows.find(row => row.nameSource?.path === path && row.nameSource.start === start);
      expect(row).toMatchObject({ targetResolution: 'exact', targetCount: 1 });
      return row!.targetLinks[0]!;
    };
    const lexical = target('app.ts', script.indexOf('#state +'));
    const keyed = target('app.ts', script.indexOf("'#state']"));
    const template = target('app.html', markup.indexOf("'#state'"));
    expect(lexical.declarationSource).toMatchObject({ path: 'app.ts', start: script.indexOf('#state = 1') });
    expect(keyed.declarationSource).toMatchObject({ path: 'app.ts', start: script.indexOf("'#state' = 2") });
    expect(template.declarationSource).toEqual(keyed.declarationSource);
    expect(lexical.targetIdentityHandle).not.toBe(keyed.targetIdentityHandle);
    expect(lexical.targetTypeMemberHandle).not.toBe(keyed.targetTypeMemberHandle);
    expect(template.targetIdentityHandle).toBe(keyed.targetIdentityHandle);

    save('app.ts', panel(`#state = 1; title = 'Hi';`));
    const updated = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const edited = updated.ask({ kind: 'runtime-expression-access-uses', page: { size: 100 } })
      .value as SemanticRuntimeExpressionAccessUseResult;
    expect(edited.rows.find(row => row.nameSource?.start === markup.indexOf("'#state'")))
      .toMatchObject({ targetResolution: 'missing', targetLinks: [] });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 45_000);

test('proxy tracking and controlled deep traversal never observe lexical private slots as properties', async () => {
  const { root, save, dispose } = routerReviewApp();
  const script = panel(`#state = 1;
  '#state' = 2;
  details = new Details();
  sibling: DemoPanel = this;
  #read() { return this.details['#state']; }
  get lexical() { return this.#state; }
  get invocation() { return this.#read(); }
  get nested() { return this.sibling.#state; }
  get keyed() { return this['#state']; }
  @computed({ deps: ['details'], deep: true }) get total() { return this.details['#state']; }`,
  `class Details extends BasePanel {
  #state = 4;
  '#state' = 5;
  private internal = 6;
  [Symbol.iterator] = function* () {};
}`);
  save('app.ts', script);
  save('app.html', '<span>${lexical} ${invocation} ${nested} ${keyed} ${total}</span>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const { rows } = app.ask({ kind: 'computed-observer-observed-dependencies', page: { size: 100 } })
      .value as SemanticComputedObserverObservedDependenciesResult;
    expect(rows.filter(row => row.memberName === 'lexical' || row.memberName === 'invocation')).toHaveLength(0);
    expect(rows.filter(row => row.memberName === 'nested')).toMatchObject([{ occurrence: { memberName: 'sibling' } }]);
    expect(rows.filter(row => row.memberName === 'keyed')).toMatchObject([{
      occurrence: { memberName: '#state', observedMemberSource: { start: script.indexOf("'#state' = 2") } },
    }]);
    const deep = rows.filter(row => row.memberName === 'total').map(row => row.occurrence);
    expect(deep.map(row => row.sourceName).sort()).toEqual(['details', 'details.#state', 'details.internal']);
    expect(deep.find(row => row.memberName === '#state')?.observedMemberSource?.start)
      .toBe(script.indexOf("'#state' = 5"));
    // Lack of proxy interception does not erase the authored access or its lexical target.
    const uses = app.ask({ kind: 'runtime-expression-access-uses', page: { size: 100 } })
      .value as SemanticRuntimeExpressionAccessUseResult;
    for (const key of ['#state', '#read']) {
      const start = script.indexOf(key, script.indexOf('export class DemoPanel'));
      expect(uses.rows.find(row => row.nameSource?.start === script.indexOf('this.' + key) + 5)).toMatchObject({
        tracking: 'untracked', targetResolution: 'exact', targetLinks: [{ declarationSource: { start } }],
      });
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 45_000);
