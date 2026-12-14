import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import * as inspection from '../src/router/migration-edit.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { chained, declarations, links, parameterLinks, renamed, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'one', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;
const dispose: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of dispose.splice(0).reverse()) cleanup();
});

async function review(script = declarations, template = links, js?: string) {
  const { root, save, dispose: remove } = routerReviewApp('installed');
  dispose.push(remove);
  save('app.html', template);
  save('app.ts', script);
  if (js != null) {
    save('calls.js', js);
    const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8')) as { compilerOptions: Record<string, unknown> };
    config.compilerOptions.allowJs = true;
    save('tsconfig.json', JSON.stringify(config));
  }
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
      editedAfter: { href: '/archive', copied: { component: 'Archive' }, previousHref: { component: 'Report' } },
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
  expect(plan.reason).toMatch(/shadowing/i);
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
}, 90_000);
