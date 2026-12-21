import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import * as imperative from '../src/router/imperative.js';
import * as navigation from '../src/router/imperative-calls.js';
import * as inspection from '../src/router/migration-edit.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { chained, declarations, links, parameterLinks, renamed, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'one', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;
const dispose: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of dispose.splice(0).reverse()) cleanup();
});

async function review(script = declarations, template = links) {
  const { root, save, dispose: remove } = routerReviewApp('installed');
  dispose.push(remove);
  save('app.html', template);
  save('app.ts', script);
  const overlay = new MutableProjectSourceOverlay();
  const options = { workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }] };
  const runtime = await createSemanticRuntime({
    ...options,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  dispose.push(() => runtime.retireWorkspaceIncarnation());
  const inventory = runtime.routerMigration({ ...request, page: { size: 100 } });
  const { revision, rows } = inventory.value;
  function select(text: string, index = 0) {
    const row = rows.filter(row => row.text === text)[index];
    expect(row, text).toBeDefined();
    return { ...request, revision, siteId: row!.siteId };
  }
  const edit = (text: string, index = 0) => runtime.routerMigrationEdit(select(text, index)).value;
  return { runtime, options, overlay, rows, select, inventory, edit, root };
}

test('edit proofs project only overlapping calls and keep guards from elsewhere in the program', async () => {
  const calls = vi.spyOn(navigation, 'projectNavigationCall');
  const providers = vi.spyOn(imperative, 'routerProviderProblem');
  const repeat = Array.from({ length: 10 }, (_, i) => "read" + i + "() { return this.router.load('reports'); }");
  // Resolving the second half of a long alias chain independently would
  // exceed the receiver depth limit and reject a site the inventory proved.
  const chain = Array.from({ length: 88 }, (_, i) =>
    'const r' + (i + 1) + '=r' + i + ';' + (i === 43 ? "r44.load('reports');" : '')).join('\n');
  repeat.push("last() { const r0=this.router; " + chain + "\nreturn r88.load('reports'); }");
  const script = "import { resolve } from '@aurelia/kernel';\nimport { IRouter } from '@aurelia/router';\n"
    + declarations.replace('class App {}', 'class App { readonly router = resolve(IRouter); ' + repeat.join('\n') + ' }');
  const { edit, rows, overlay, root, runtime, select } = await review(script, '<a load="reports">x</a><au-viewport></au-viewport>');
  expect(rows.filter(row => row.kind === 'imperative')).toHaveLength(12);
  expect(calls).toHaveBeenCalledTimes(12);
  expect(providers).toHaveBeenCalledTimes(1);

  calls.mockClear();
  providers.mockClear();
  expect(edit('load="reports"').status).toBe('proposed');
  expect(calls).not.toHaveBeenCalled();
  expect(providers).toHaveBeenCalledTimes(2);
  const last = select("'reports'", 11);
  const proposal = runtime.routerMigrationEdit(last);
  expect(proposal.value.status).toBe('proposed');
  expect(proposal.value.edit?.source.start).toBe(script.lastIndexOf("'reports'"));
  expect(calls).toHaveBeenCalledTimes(2);
  expect(providers).toHaveBeenCalledTimes(4);
  expect(runtime.routerMigrationEdit(last).value).toEqual(proposal.value);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(providers).toHaveBeenCalledTimes(4);
  overlay.write(path.join(root, 'app.ts'), script.replace('class Report {}', 'class Report { canLoad() { return false; } }'));
  expect(edit('load="reports"').status).toBe('stale');
  const guarded = runtime.routerMigration({ ...request, kind: 'template' }).value;
  expect(guarded.rows[0]!.status).toBe('unknown');
  const decision = runtime.routerMigrationEdit({ ...request, siteId: guarded.rows[0]!.siteId, revision: guarded.revision });
  expect(decision.value.status).toBe('refused');
}, 90_000);

test('re-lower one quoted link, re-enter both old URLs, and never apply the private trial', async () => {
  const token = "load = 'reports'";
  const markup = "<!-- 📚 -->\r\n<a load = 'reports'>first</a>\r\n<a load = 'reports'>second</a><au-viewport></au-viewport>";
  const { select, options, overlay, root, inventory, runtime } = await review(declarations, markup);
  const a = select(token);
  const b = select(token, 1);
  const spy = vi.spyOn(inspection, 'inspectMigrationSite');
  const answer = runtime.routerMigrationEdit(b);
  expect(answer.value).toMatchObject({
    status: 'proposed', inventoryBasisRevision: inventory.analysisBasis?.revision, siteId: b.siteId,
    edit: { source: inventory.value.rows[1]!.source, oldText: token, newText: "load = 'route: reports'" },
    placements: [{
      before: { href: '/reports', address: '/archive', destination: { component: 'Archive' } },
      after: { destination: { component: 'Report' }, previousHref: { component: 'Report' }, previousAddress: { component: 'Archive' } },
      editedBefore: { href: '/reports', address: '/archive' },
      editedAfter: { href: '/archive', copied: { component: 'Archive' },
        saved: { component: 'Report' }, previousHref: { component: 'Report' } },
      editedLegacy: { href: '/archive', previousHref: { component: 'Archive' }, reload: { component: 'Archive' } },
    }],
  });
  const edit = answer.value.edit!;
  const proof = answer.value.proposalId;
  expect(spy).toHaveBeenCalledTimes(2);
  Object.assign(answer.value.edit!, { newText: 'tampered' });
  const warm = runtime.routerMigrationEdit(b);
  expect(warm.value.edit?.newText).toBe("load = 'route: reports'");
  expect(warm.value.proposalId).toBe(proof);
  expect(warm.analysisBasis).toEqual(answer.analysisBasis);
  expect(spy).toHaveBeenCalledTimes(2);
  const controller = new AbortController();
  controller.abort();
  expect(() => runtime.routerMigrationEdit({ ...b, signal: controller.signal })).toThrow();
  expect(runtime.routerMigrationEdit(a).value.proposalId).not.toBe(proof);
  const cold = await createSemanticRuntime({ ...options, storeKey: 'cold-edit' });
  dispose.push(() => cold.retireWorkspaceIncarnation());
  expect(cold.routerMigrationEdit(b).value).toEqual(warm.value);
  const file = path.join(root, 'app.html');
  expect(readFileSync(file, 'utf8')).toBe(markup);
  expect(runtime.routerMigration(request).value.rows).toEqual(inventory.value.rows);
  const updated = markup.slice(0, edit.source.start) + warm.value.edit!.newText + markup.slice(edit.source.end);
  expect(updated).toBe(markup.replace("load = 'reports'>second", "load = 'route: reports'>second"));
  overlay.write(file, updated);
  expect(receipt(warm)?.isCurrent()).toBe(false);
  expect(runtime.routerMigrationEdit(b).value).toMatchObject({ status: 'stale', edit: null, proposalId: null });
  const refreshed = runtime.routerMigration(request);
  expect(refreshed.value.rows.map(row => row.after?.destination?.component)).toEqual(['Report', 'Archive']);
  overlay.write(file, markup);
  expect(runtime.routerMigrationEdit(b).value).toEqual(warm.value);
  const script = path.join(root, 'app.ts');
  overlay.write(script, renamed);
  expect(runtime.routerMigrationEdit(b).value).toMatchObject({ status: 'stale', edit: null });
  overlay.write(script, declarations);
  expect(runtime.routerMigrationEdit(b).value.proposalId).toBe(proof);
}, 120_000);

test('preserve string vs object input roles with backed binding edits; never take a caller-supplied replacement', async () => {
  const { runtime, edit, select } = await review(declarations, `
    <a load="route: archive">old identity slot</a>
    <a load.bind="'reports'">bound</a>
    <a href="reports">managed</a>
    <a load="item(id=42)">old parameter syntax</a>
    <a load="items/42">stable</a>
    <a load=reports>unquoted</a>
    <a load="reports" href.bind="'archive'">writers</a>
    <a load="route: archive; active.bind: active">options</a>
    <au-viewport></au-viewport>`);
  for (const [original, replacement] of [
    ['load="route: archive"', 'load="archive"'],
    [`load.bind="'reports'"`, `load.bind="{ component: 'reports' }"`],
    ['href="reports"', `href.bind="{ component: 'reports' }"`],
    ['load="item(id=42)"', 'load="items/42"'],
  ] as const) {
    const result = edit(original);
    expect(result, result.reason).toMatchObject({ status: 'proposed', edit: { oldText: original, newText: replacement } });
  }
  for (const text of ['load="items/42"', 'load=reports', 'load="reports"', 'load="route: archive; active.bind: active"']) {
    expect(edit(text), text).toMatchObject({ status: 'refused', edit: null, proposalId: null });
  }
  const old = runtime.routerMigration({ ...request, target: 'redesign-2595' });
  expect(runtime.routerMigrationEdit({
    ...request, revision: old.value.revision, target: 'redesign-2595', siteId: old.value.rows[0]!.siteId,
  }).value).toMatchObject({ status: 'refused', edit: null });
  const forged = { ...select('href="reports"'), newText: 'fake', source: { filePath: 'another.ts' } };
  expect(runtime.routerMigrationEdit(forged).value.edit?.newText).toBe(`href.bind="{ component: 'reports' }"`);
}, 120_000);

test('a shadowing id on the generated path blocks a click-only repair', async () => {
  const { edit } = await review(chained);
  const plan = edit('load="reports"');
  expect(plan).toMatchObject({
    status: 'refused', edit: null,
    placements: [{ before: { destination: { component: 'Archive' }, reload: { component: 'Further' } }, editedAfter: null }],
  });
  expect(plan.reason).toMatch(/RC\.2.*Further.*instead of Archive.*shadowing id/i);
}, 90_000);

test('the sole named viewport can lose its suffix without silently changing parameter data', async () => {
  const { edit } = await review(declarations, parameterLinks);
  const plan = edit('load="items/42@main"');
  expect(plan, plan.reason).toMatchObject({
    status: 'proposed', edit: { newText: 'load="items/42"' },
    placements: [{
      before: { address: '/items/42@main', destination: { parameters: { id: '42' } } },
      after: { destination: { parameters: { id: '42@main' } } },
      legacy: { address: '/items/42%40main', copied: { parameters: { id: '42' } } },
      editedAfter: { address: '/items/42', destination: { parameters: { id: '42' }, viewport: 'main' } },
    }],
  });
  expect(plan.tradeoffs.join(' ')).toMatch(/viewport suffix/);
  const alreadyPlain = edit('load="items/42"');
  expect(alreadyPlain).toMatchObject({
    status: 'refused', edit: null, reason: expect.stringMatching(/old addresses/),
    placements: [{
      before: { href: '/items/42', address: '/items/42@main' },
      after: { previousHref: { parameters: { id: '42' } }, previousAddress: { parameters: { id: '42@main' } } },
      legacy: { previousAddress: { parameters: { id: '42' } } },
    }],
  });
}, 90_000);

test('an invalid configuration can still be reviewed but cannot authorize a change under fallback defaults', async () => {
  const { runtime, root, overlay, select } = await review();
  const active = select('load="reports"');
  const file = path.join(root, 'aurelia.project.json');
  for (const invalid of ['{"version":2,"frameworkProfile":"not-a-pin"}', '{']) {
    overlay.write(file, invalid);
    expect(runtime.routerMigrationEdit(active).value.status).toBe('stale');
    const { rows, revision } = runtime.routerMigration(request).value;
    expect(rows[0]?.status).toBe('changed');
    const blocked = runtime.routerMigrationEdit({ ...request, revision, siteId: rows[0]!.siteId });
    expect(blocked.value).toMatchObject({ status: 'refused', edit: null, reason: expect.stringContaining('aurelia.project.json') });
  }
}, 90_000);

test('secondary aliases keep their exact authored path and suffix, not the first path of an inferred id', async () => {
  const script = declarations.replace("id:'reports',path:'archive'", "id:'dashboard',path:['start','board']");
  const { edit } = await review(script, `
    <a load="route: board?focus=1#today">Board</a>
    <a load="route: dashboard">Board by id</a>
    <au-viewport></au-viewport>`);
  const result = edit('load="route: board?focus=1#today"');
  expect(result, result.reason).toMatchObject({
    status: 'proposed', edit: { newText: 'load="board?focus=1#today"' },
    placements: [{
      before: { address: '/board?focus=1#today' },
      after: { disposition: 'no-href', href: null },
      editedAfter: { href: '/board?focus=1#today', address: '/board?focus=1#today' },
    }],
  });
  expect(edit('load="route: dashboard"')).toMatchObject({ status: 'refused', edit: null });
}, 90_000);

test('a viewport suffix can collide with fixed path text; a visible link can reopen another component', async () => {
  const script = declarations.replace("id:'reports',path:'archive'", "id:'literal',path:'mail@main'")
    .replace("id:'report-list',path:'reports'", "id:'mail-page',path:'mail'");
  const { edit } = await review(script, '<a load="mail@main">Mail</a><au-viewport name="main"></au-viewport>');
  const plan = edit('load="mail@main"');
  expect(plan, plan.reason).toMatchObject({
    status: 'proposed', edit: { newText: 'load="mail"' },
    placements: [{
      before: { destination: { component: 'Report' }, address: '/mail@main' },
      after: { destination: { component: 'Archive' }, address: '/mail@main' },
      legacy: { destination: { component: 'Archive' }, copied: { component: 'Report' }, reload: { component: 'Report' } },
      editedAfter: { destination: { component: 'Report' }, address: '/mail' },
    }],
  });
}, 90_000);

test('only an ordinary single-owner anchor can authorize its binding rewrite', async () => {
  const script = "import { ShortHandBindingSyntax } from 'aurelia';\n"
    + declarations.replace('StandardConfiguration,RouterConfiguration', 'StandardConfiguration,ShortHandBindingSyntax,RouterConfiguration');
  const { rows, edit } = await review(script, `
<a load="reports" :href="target">Short writer</a>
<a load="reports" @click="listen()">Short handler</a>
<a load="reports" as-element="other-thing">Surrogate</a>
<svg><a load="reports">SVG</a></svg>
<a load="reports" data-external>External</a>
<au-viewport></au-viewport>`);
  const sites = rows.filter(row => row.text === 'load="reports"');
  expect(sites).toHaveLength(5);
  for (let i = 0; i < sites.length; i++) {
    expect(edit('load="reports"', i), String(i)).toMatchObject({ status: 'refused', edit: null });
  }
}, 90_000);

test('a second viewport, dynamic default, lazy identity or competing written id is not cleared by an apparent click match', async () => {
  const duplicate = declarations.replace("id:'item',path:'items/:id'", "id:'reports',path:'more'");
  const lazy = declarations.replace('component:Archive', "component: () => import('./app').then(m => m.Archive)");
  const dynamic = declarations.replace("template:'Archive'", "template:'<au-viewport default.bind=\"dynamic\"></au-viewport>'");
  for (const [script, template] of [
    [declarations, '<a load="items/42@main">Item</a><au-viewport name="first"></au-viewport><au-viewport name="main"></au-viewport>'],
    [duplicate, links], [lazy, links], [dynamic, links],
  ] as const) {
    const { rows, edit } = await review(script, template);
    expect(edit(rows[0]!.text), script).toMatchObject({ status: 'refused', edit: null });
  }
}, 120_000);

test('a change in physical ownership revokes a cached edit even when the file bytes are identical', async () => {
  const { root, dispose: remove } = routerReviewApp('installed');
  dispose.push(remove);
  const host = new NodeSemanticRuntimeProjectInputHost();
  const physical = host.realpath.bind(host);
  const file = path.join(root, 'app.html');
  let linked = false;
  vi.spyOn(host, 'realpath').mockImplementation(value => linked && path.resolve(value) === file
    ? path.resolve(root, '../elsewhere/app.html') : physical(value));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  dispose.push(() => runtime.retireWorkspaceIncarnation());
  const check = () => {
    const { rows, revision } = runtime.routerMigration(request).value;
    return runtime.routerMigrationEdit({ ...request, revision, siteId: rows[0]!.siteId });
  };
  const initial = check();
  expect(initial.value.status).toBe('proposed');
  expect(check().value.proposalId).toBe(initial.value.proposalId);
  linked = true;
  expect(receipt(initial)?.isCurrent()).toBe(false);
  expect(check().value).toMatchObject({
    status: 'refused', edit: null, proposalId: null, reason: expect.stringMatching(/link inside this workspace/),
  });
  linked = false;
  expect(check().value).toEqual(initial.value);
}, 90_000);
