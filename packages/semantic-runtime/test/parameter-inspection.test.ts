import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticAppQuery, SemanticRuntimeAnswer, SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { navigationLookupOpen, type SemanticNavigationContext } from '../src/api/navigation-context.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import * as links from '../src/router/migration-templates.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const script = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, IRouteContext } from '@aurelia/router';
import { customElement, StandardConfiguration, Aurelia } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'job-card', template: 'Job' })
class Job {
  owner = resolve(IRouteContext).getRouteParameters<{id:string},'parent-first'>({mergeStrategy:'parent-first'});
  note = this.owner.id;
}
@route({routes:[{id:'jobs', path:'jobs/:id', component:Job}]})
@customElement({name:'garage-pane', template:'<au-viewport></au-viewport>'})
class Garage {}
@route({routes:[{id:'garages', path:'garages/:id', component:Garage}]})
@customElement({name:'service-shop', template})
class App { useStored = false; }
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();`;
const link = '<a load="garages/G1/jobs/J1?view=list">Open</a>';
const page = '🛠 ' + link + '\r\n<au-viewport></au-viewport>';
const point = (filePath: string, text: string, token: string) => {
  const offset = text.indexOf(token);
  expect(offset).toBeGreaterThanOrEqual(0);
  const lines = text.slice(0, offset).split('\n');
  return { filePath, line: lines.length - 1, character: lines.at(-1)!.length };
};
const local = { kind: 'navigation-context', cursor: point('app.ts', script, 'id;') } as const;
const reverse = { ...local, includeIncoming: true };
const forward = { kind: 'navigation-context', cursor: point('app.html', page, 'garages') } as const;
const options = { inquiryProfile: 'lsp-cursor', appRetention: 'retain-app' } as const;

async function fixture() {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', page);
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: app.root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  onTestFinished(() => { runtime.retireWorkspaceIncarnation(); app.dispose(); });
  const ask = async (q: SemanticAppQuery) => await runtime.answerAppQuery({ ...options, ...q });
  const set = (file: string, text: string) => overlay.write(path.join(app.root, file), text);
  return { root: app.root, runtime, ask, set };
}

function examples(answer: SemanticRuntimeAnswer<unknown>) {
  const { reader } = answer.value as SemanticNavigationContext;
  expect(reader?.key).toBe('id');
  return reader!.incoming!.map(example => {
    const field = example.read.results.find(row => row.key === 'id');
    return [example.source.start, example.read.label, field?.values?.map(value => [value.routeId, value.value])];
  });
}

test('explicit examples and a local read have separate retained answers, including in a mixed batch', async () => {
  const { ask, runtime } = await fixture();
  const traversal = vi.spyOn(links, 'templateMigrationInputs');
  try {
    const selected = await ask(local);
    expect(selected).toMatchObject({
      result: 'answered', selection: 'exact',
      value: { text: 'this.owner.id', reader: { key: 'id', incoming: null, read: { mergeStrategy: 'parent-first' } } },
    });
    expect(traversal).not.toHaveBeenCalled();
    const inspected = await ask(reverse);
    expect(examples(inspected)).toEqual([[page.indexOf('load='), 'owner', [['garages', 'G1']]]]);
    expect(traversal).toHaveBeenCalled();
    expect((await ask({ ...local, includeIncoming: false })).value).toEqual(selected.value);
    const batch = await runtime.answerAppQueries({ ...options, queries: [reverse, local, reverse] });
    expect(batch.value.rows.map(row => row.answer.value)).toEqual([inspected.value, selected.value, inspected.value]);
  } finally { traversal.mockRestore(); }
}, 90_000);

test('the same receiver and URL text cannot preserve a stale incoming source, value or owner', async () => {
  const { ask, set } = await fixture();
  const held = await ask(reverse);
  expect(receipt(held)?.isCurrent()).toBe(true);
  set('app.html', page.replace('G1', 'G2'));
  expect(receipt(held)?.isCurrent()).toBe(false);
  const newer = await ask(reverse);
  expect(examples(newer)).toEqual([[page.indexOf('load='), 'owner', [['garages', 'G2']]]]);
  expect(examples(held)).toEqual([[page.indexOf('load='), 'owner', [['garages', 'G1']]]]);
  set('app.html', page.replace(link, link + '\r\n' + link));
  const duplicate = await ask(reverse);
  expect(duplicate.selection).toBe('exact');
  const begin = page.indexOf('load=');
  expect(examples(duplicate)).toEqual([
    [begin, 'owner', [['garages', 'G1']]],
    [begin + link.length + 2, 'owner', [['garages', 'G1']]],
  ]);
  set('app.html', page.replace(link, ''));
  const empty = await ask(reverse);
  expect(empty).toMatchObject({ result: 'answered', selection: 'exact', coverage: 'open', value: { reader: { incoming: [] } } });
  set('app.html', page);
  expect((await ask(reverse)).value).toEqual(held.value);
  set('app.ts', script.replace('garages/:id', 'garages/:no'));
  const changed = await ask(reverse);
  expect(examples(changed)).toEqual([[begin, 'owner', [['jobs', 'J1']]]]);
  const nav = await ask(forward);
  const cursor = await ask({ ...forward, kind: 'template-cursor-info' });
  expect((cursor.value as SemanticTemplateCursorInfoResult).navigationContext).toEqual(nav.value);
  set('app.ts', script);
  expect((await ask(reverse)).value).toEqual(held.value);
}, 120_000);

test('an explicit reverse search does not turn its bounded sample into proof about unlisted callers', async () => {
  const { ask, set } = await fixture();
  const inputs = Array.from({ length: 129 }, (_, index) => link.replace('G1', 'G' + index));
  const text = inputs.join('\n') + '\n<au-viewport></au-viewport>';
  set('app.html', text);
  const localAnswer = await ask(local);
  expect(localAnswer).toMatchObject({ selection: 'exact', value: { reader: { incoming: null } } });
  const result = await ask(reverse);
  expect(result).toMatchObject({ result: 'answered', coverage: 'open', value: {
    reader: { reason: expect.stringMatching(/limit/i) },
  } });
  const entries = (result.value as SemanticNavigationContext).reader!.incoming!;
  expect(entries).toHaveLength(128);
  const seen = new Set(entries.map(row => row.source.start));
  expect(seen.size).toBe(entries.length);
  for (const example of entries) {
    const { source, read } = example;
    const value = read.results.find(row => row.key === 'id')!.values![0]!;
    expect(text.slice(source.start, source.end)).toContain('garages/' + String(value.value) + '/jobs/');
  }
  const omitted = inputs.find(entry => !seen.has(text.indexOf(entry) + entry.indexOf('load=')))!;
  const route = point('app.html', text, omitted.slice(9));
  const answer = await ask({ ...forward, cursor: route });
  expect(answer).toMatchObject({ selection: 'exact', value: {
    rows: [{ status: 'planned', parameters: { reads: [{ results: expect.arrayContaining([
      expect.objectContaining({ key: 'id', values: [expect.objectContaining({ value: omitted.split('/')[1] })] }),
    ]) }] } }],
  } });
  expect((await ask(local)).value).toEqual(localAnswer.value);
}, 90_000);

test('an eager whole-path recognition keeps each parameter at its actual declaring level', async () => {
  const { ask, set } = await fixture();
  const eager = script.replace('RouterConfiguration).app', 'RouterConfiguration.customize({useEagerLoading:true})).app');
  set('app.ts', eager);
  set('app.html', page.replace('?view=list', ''));
  const answer = await ask(forward);
  const navigation = answer.value as SemanticNavigationContext;
  expect(navigation.rows[0]?.outcome?.destination?.component).toBe('Job');
  const params = navigation.rows[0]?.parameters;
  expect(params?.chain).toMatchObject([
    { depth: 0, path: [] },
    { depth: 1, routeId: 'garages', path: [{ key: 'id', value: 'G1' }] },
    { depth: 2, routeId: 'jobs', path: [{ key: 'id', value: 'J1' }] },
  ]);
  expect(examples(await ask(reverse))).toEqual([[page.indexOf('load='), 'owner', [['garages', 'G1']]]]);
}, 60_000);

test('dynamic reader options do not hide a proved navigation or give the old table a silent default', async () => {
  const { ask, set } = await fixture();
  const policy = script.replace("mergeStrategy:'parent-first'", "mergeStrategy:'parent-first', ...this.policy")
    .replace('class Job {', "class Job { policy = Math.random() ? {includeQueryParams:true} : {};");
  set('app.ts', policy);
  const nav = await ask(forward);
  expect(nav).toMatchObject({
    result: 'answered', coverage: 'open', value: {
      rows: [{ status: 'planned', outcome: { destination: { component: 'Job' } },
        parameters: { reads: [{ reason: expect.any(String) }] } }],
    },
  });
  expect(navigationLookupOpen(nav.value as SemanticNavigationContext)).toBe(false);
  const table = await ask({ kind: 'route-context-parameter-reads' });
  expect(table.value).toMatchObject({ rows: [{ runtimeOptionsProblem: expect.any(String) }] });
  const target = point('app.ts', policy, 'getRouteParameters');
  expect(await ask({ ...reverse, cursor: target })).toMatchObject({ coverage: 'open' });
}, 60_000);
