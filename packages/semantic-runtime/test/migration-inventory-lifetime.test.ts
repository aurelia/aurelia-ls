import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { SemanticRuntimeAnalysisReceipt, semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime, SemanticRuntime } from '../src/api/runtime.js';
import type { SemanticRouterMigrationRequest, SemanticRouterMigrationRow } from '../src/api/router-migration.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import * as migration from '../src/router/migration.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { declarations, links, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'one', target: 'redesign-2595', inquiryProfile: 'mcp-orientation' } as const;
const exact = {
  projectKey: request.projectKey, applicationEntrypointPolicy: 'aggregate-independent-graphs',
  analysisDepth: 'binding-observation', templateAnalysisBreadth: 'app-aggregate', includeAuthoringTemplates: true,
} as const;

afterEach(() => { vi.restoreAllMocks(); });

test('discovery limits and uncompiled template candidates qualify the whole review without inventing sites', async () => {
  const { root, save, dispose } = routerReviewApp();
  const read = async (maxFiles?: number) => {
    const runtime = await createSemanticRuntime({
      workspaceRoot: path.dirname(root),
      projects: [{ rootDir: root, projectKey: request.projectKey, sourceDiscoveryOptions: { maxFiles } }],
    });
    try {
      return runtime.routerMigration({ ...request, status: 'changed', page: { size: 0 } });
    } finally { runtime.retireWorkspaceIncarnation(); }
  };
  try {
    save('app.html', '<a load="reports">link</a><au-viewport></au-viewport>');
    save('index.html', '<a href="reports">host document</a>');
    const complete = await read();
    expect(complete.coverage).toBe('complete');
    expect(complete.value.totals).toMatchObject({ rows: 1, changed: 1, gap: 0 });

    // The limit admits app.html, app.ts, index.html, tsconfig.json and typings.d.ts.
    save('unreviewed.html', '<a load="reports">not a compiler input</a>');
    const limited = await read(5);
    expect(limited.coverage).toBe('truncated');
    expect(limited.value.totals).toEqual(complete.value.totals);
    expect(limited.value.manualChecks.join(' ')).toContain('maxFiles=5');
    expect(limited.value.summary).toContain('maxFiles=5');

    const discovered = await read(50);
    expect(discovered.coverage).toBe('open');
    expect(discovered.value.totals).toEqual(complete.value.totals);
    expect(discovered.value.summary).toContain('1 unreviewed');
    const checks = discovered.value.manualChecks.join(' ');
    expect(checks).toContain('unreviewed.html');
    expect(checks).not.toMatch(/app\.html|index\.html|maxFiles/);
    expect(new Set([complete, limited, discovered].map(result => result.value.revision)).size).toBe(3);
  } finally { dispose(); }
}, 90_000);

test('real repeated links replay across stores and lose authority after an untouched declaration changes', async () => {
  const { root, save, dispose } = routerReviewApp();
  const file = path.join(root, 'app.html');
  const script = path.join(root, 'app.ts');
  const markup = '<!-- 🧭 -->\r\n<a load="reports">another</a>\r\n' + links;
  save('app.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const options = {
    workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  };
  const first = await createSemanticRuntime({ ...options, storeKey: 'first' });
  const second = await createSemanticRuntime({
    ...options, storeKey: 'second',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const one = first.routerMigration({ ...request, page: { size: 1 } });
    const entry = one.value.rows[0]!;
    expect(entry.status).toBe('changed');
    expect(markup.slice(entry.source.start, entry.source.end)).toBe('load="reports"');
    expect(entry.before?.destination?.component).toBe('Archive');
    expect(entry.after?.destination?.component).toBe('Report');
    const page = { cursor: one.page!.nextCursor!, size: 1 };
    const two = second.routerMigration({ ...request, page });
    expect(two.result).toBe('answered');
    expect(two.value.revision).toBe(one.value.revision);
    const next = two.value.rows[0]!;
    expect(next.text).toBe(entry.text);
    expect(next.siteId).not.toBe(entry.siteId);
    const point = second.routerMigration({ ...request, source: { filePath: file, offset: entry.source.start + 1 } });
    expect(point.value.rows).toEqual([entry]);

    // Neither the selected text nor any navigation outcome changes.
    overlay.write(script, declarations + '\nexport const unrelated = 1;\n');
    expect(receipt(one)?.isCurrent()).toBe(false);
    expect(second.routerMigration({ ...request, page }).page?.cursorProblem?.kind).toBe('stale');
    expect(second.routerMigration({ ...request, rowId: entry.id })).toMatchObject({
      result: 'invalid', value: { selectionProblem: 'row-not-found', rows: [], manualChecks: [] },
    });
    overlay.write(script, declarations);
    expect(second.routerMigration({ ...request, siteId: entry.siteId }).value.rows).toEqual([entry]);
  } finally { first.retireWorkspaceIncarnation(); second.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

/** Hold visible rows constant to distinguish read invalidation from comparing two different serialized arrays. */
function controlled() {
  const project = routerReviewApp();
  const file = path.join(project.root, 'app.html');
  const lateProbe = path.join(project.root, 'comparison-only.txt');
  const overlay = new MutableProjectSourceOverlay();
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const options = {
    workspaceRoot: project.root, projects: [{ rootDir: project.root, projectKey: request.projectKey }],
    projectInputAuthority: authority,
  };
  const rows: SemanticRouterMigrationRow[] = [1, 32, 63].map(start => ({
    source: { filePath: file, start, end: start + 1 },
    kind: 'template', operation: 'load', status: 'unknown', text: 'reports',
    owner: 'App', ownerSource: null, registration: null, installedVersion: null, activeProfile: null,
    before: null, after: null, legacy: null, reason: 'control', alternatives: [], manualChecks: ['verify'],
  }));
  const collect = vi.spyOn(migration, 'collectRouterMigrationRows').mockImplementation((_store, emission) => {
    emission.project.inputGeneration.host.readFile(lateProbe);
    return rows;
  });
  return { ...project, file, lateProbe, overlay, options, collect };
}

test('diagnostics and unrelated lazy resolutions cannot change the router revision, even on a nonretained miss', async () => {
  const { options, file, collect, dispose } = controlled();
  const runtime = await createSemanticRuntime(options);
  try {
    const first = runtime.routerMigration({ ...request, page: { size: 1 } });
    const cursor = first.page!.nextCursor!;
    const { id } = first.value.rows[0]!;
    expect(collect).toHaveBeenCalledTimes(1);
    const live = await runtime.openApp(exact);
    const original = live.analysisGenerationReference;
    live.ask({ kind: 'app-diagnostics', page: { size: 100 } });
    live.emission.typeSystem.readPackageEdge(path.join(live.project.rootDir, 'app.ts'), 'unrelated-lazy-probe');
    const fresh = runtime.routerMigration({ ...request, inquiryProfile: 'fixture', page: { size: 1, cursor } });
    expect(fresh.result).toBe('answered');
    expect(fresh.value.revision).toBe(first.value.revision);
    expect(fresh.analysisBasis).toEqual(first.analysisBasis);
    expect(fresh.value.rows[0]!.source.start).toBe(32);
    expect(collect).toHaveBeenCalledTimes(2);
    // The returned page and its nested objects are not owned by either retained cache.
    (first.value.rows[0]!.source as { start: number }).start = 999;
    const point = runtime.routerMigration({ ...request, source: { filePath: file, offset: 1 }, inquiryProfile: 'lsp-cursor' });
    expect(point.value.rows).toMatchObject([{ id, source: { start: 1 } }]);
    expect(runtime.routerMigration({ ...request, rowId: id }).value.rows[0]!.source.start).toBe(1);
    expect(collect).toHaveBeenCalledTimes(2);
    expect(await runtime.openApp(exact)).toBe(live);
    expect(live.analysisGenerationReference).toEqual(original);
    runtime.routerMigration(request);
    for (const size of [NaN, Infinity, -1]) {
      expect(() => runtime.routerMigration({ ...request, page: { size } })).toThrow(RangeError);
    }
    for (const invalid of [{ page: [] }, { rowId: NaN }, { siteId: Infinity }, { owner: NaN }]) {
      expect(() => runtime.routerMigration({ ...request, ...invalid } as SemanticRouterMigrationRequest)).toThrow(TypeError);
    }
    runtime.sessionAnalysisCacheClear();
    expect(receipt(first)?.isCurrent()).toBe(false);
    const again = runtime.routerMigration({ ...request, rowId: id });
    expect(again.result).toBe('answered');
    expect(collect).toHaveBeenCalledTimes(3);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedAppCount).toBe(0);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a mutable caller cannot publish one selector or target under another retained key', async () => {
  const { options, collect, file, dispose } = controlled();
  const runtime = await createSemanticRuntime(options);
  const mutable = {
    ...request, target: request.target as SemanticRouterMigrationRequest['target'],
    source: { filePath: file, offset: 1 }, page: { size: 1 }, pagePolicy: { maxSize: 1 },
  };
  const original = structuredClone(mutable);
  const collector = collect.getMockImplementation()!;
  collect.mockImplementationOnce((...args) => {
    mutable.target = LATEST_ROUTER_MIGRATION_TARGET;
    mutable.source.offset = 63;
    mutable.page.size = 0;
    mutable.pagePolicy.maxSize = 10;
    return collector(...args);
  });
  try {
    const response = runtime.routerMigration(mutable);
    expect(response.value).toMatchObject({ target: original.target, rows: [{ source: { start: 1 } }] });
    expect(runtime.routerMigration(original).value).toEqual(response.value);
    expect(collect).toHaveBeenCalledTimes(1);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a managed result and its next page independently validate newly appearing dependencies, selectors and targets', async () => {
  const { options, collect, overlay, lateProbe, dispose } = controlled();
  const session = new ManagedSemanticWorkspaceSession(options);
  try {
    const first = await session.runWithReceipt(({ runtime }) => runtime.routerMigration({ ...request, page: { size: 1 } }));
    try {
      const { id, siteId } = first.value.value.rows[0]!;
      const page = { size: 1, cursor: first.value.page!.nextCursor! };
      expect(first.receipt.observesProjectInput(options.projectInputAuthority.fileContentReadKey(lateProbe))).toBe(true);
      const next = await session.run(({ runtime }) => runtime.routerMigration({ ...request, page }));
      expect(next.value.rows[0]!.id).not.toBe(id);
      expect(collect).toHaveBeenCalledTimes(1);
      const other = await session.run(({ runtime }) => runtime.routerMigration({
        ...request, target: LATEST_ROUTER_MIGRATION_TARGET, page,
      }));
      expect(other.page?.cursorProblem?.kind).toBe('query-mismatch');
      expect(other.value.rows).toEqual([]);
      expect(collect.mock.calls.at(-1)?.[3]).toBe(LATEST_ROUTER_MIGRATION_TARGET);
      overlay.write(lateProbe, 'now present');
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(first.receipt))).toBe(false);
      const stale = await session.run(({ runtime }) => runtime.routerMigration({ ...request, page }));
      expect(stale.page?.cursorProblem?.kind).toBe('stale');
      expect(stale.value).toMatchObject({ rows: [], manualChecks: [] });
      const replacement = await session.run(({ runtime }) => runtime.routerMigration(request));
      expect(replacement.value.revision).not.toBe(first.value.value.revision);
      for (const selector of [{ rowId: id }, { siteId }]) {
        const answer = await session.run(({ runtime }) => runtime.routerMigration({ ...request, ...selector }));
        expect(answer).toMatchObject({ result: 'invalid', value: { rows: [], manualChecks: [] } });
      }
    } finally { first.receipt.dispose(); }
  } finally { await session.dispose(); dispose(); }
}, 90_000);

test('cancelled, failed and stale attempts cannot publish a scan, consume the live app or leak a temporary epoch', async () => {
  const { options, collect, overlay, file, dispose } = controlled();
  const runtime = await createSemanticRuntime(options);
  const live = await runtime.openApp({ projectKey: request.projectKey });
  const releases = vi.spyOn(SemanticRuntime.prototype, 'sessionAnalysisCacheClear');
  try {
    const signal = new AbortController();
    const cancelled = new Error('Review cancelled');
    expect(() => runtime.routerMigration({ ...request, signal: AbortSignal.abort(cancelled) })).toThrow(cancelled);
    collect.mockImplementationOnce(() => { throw new Error('Analysis unavailable'); });
    expect(() => runtime.routerMigration(request)).toThrow('Analysis unavailable');
    const validate = SemanticRuntimeAnalysisReceipt.prototype.assertCurrent;
    vi.spyOn(SemanticRuntimeAnalysisReceipt.prototype, 'assertCurrent').mockImplementationOnce(function (
      this: SemanticRuntimeAnalysisReceipt,
    ) {
      validate.call(this);
      signal.abort(cancelled);
    });
    expect(() => runtime.routerMigration({ ...request, signal: signal.signal })).toThrow(cancelled);
    expect(collect).toHaveBeenCalledTimes(2);
    const success = runtime.routerMigration(request);
    expect(success.value.rows).toHaveLength(3);
    expect(collect).toHaveBeenCalledTimes(3);
    expect(live.isCurrent()).toBe(true);
    collect.mockImplementationOnce(() => {
      overlay.write(file, '<p>newer</p>');
      return [];
    });
    expect(() => runtime.routerMigration({ ...request, inquiryProfile: 'fixture' })).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    expect(receipt(success)?.isCurrent()).toBe(false);
    expect(releases).toHaveBeenCalledTimes(4);
    for (const result of releases.mock.results) expect(result.value.value).toMatchObject({
      disposedCachedApps: 1, remainingCachedApps: 0, remainingTypeSystemProjects: 0, remainingStaticProjectEvaluations: 0,
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('site review and flat placement pages share one managed proof without sharing cursors or mutable payloads', async () => {
  const { options, collect, overlay, lateProbe, dispose } = controlled();
  const session = new ManagedSemanticWorkspaceSession(options);
  try {
    const input = { ...request, inquiryProfile: 'lsp-cursor', page: { size: 1 } } as const;
    const first = await session.runWithReceipt(({ runtime }) => runtime.routerMigrationSites(input));
    try {
      const row = first.value.value.rows[0]!;
      const { revision, inventoryBasisRevision } = first.value.value;
      expect(inventoryBasisRevision).toBe(first.value.analysisBasis!.revision);
      expect(first.receipt.observesProjectInput(options.projectInputAuthority.fileContentReadKey(lateProbe))).toBe(true);
      const page = { size: 1, cursor: first.value.page!.nextCursor };
      const next = await session.run(({ runtime }) => runtime.routerMigrationSites({ ...input, page }));
      expect(next.value.rows[0]!.siteId).not.toBe(row.siteId);
      const detail = await session.run(({ runtime }) => runtime.routerMigration({ ...input, siteId: row.siteId }));
      expect(detail.value.rows[0]!.id).toBe(row.rowId);
      expect(detail.value.revision).toBe(revision);
      expect(detail.analysisBasis).toEqual(first.value.analysisBasis);
      expect(collect).toHaveBeenCalledTimes(1);
      const other = await session.run(({ runtime }) => runtime.routerMigration({ ...input, page }));
      expect(other.page?.cursorProblem?.kind).toBe('query-mismatch');
      const otherPin = await session.run(({ runtime }) => runtime.routerMigrationSites({
        ...input, target: LATEST_ROUTER_MIGRATION_TARGET, page,
      }));
      expect(otherPin.page?.cursorProblem?.kind).toBe('query-mismatch');
      const exact = structuredClone(row);
      (row.owners as string[]).push('other');
      Object.assign(row.source, { start: 12345 });
      Object.assign(row.counts, { rows: 98765 });
      const warm = await session.run(({ runtime }) => runtime.routerMigrationSites(input));
      expect(warm.value.rows).toEqual([exact]);
      const cold = await session.run(({ runtime }) => runtime.routerMigrationSites({ ...input, inquiryProfile: 'fixture' }));
      expect(cold.value).toEqual(warm.value);
      expect(cold.analysisBasis).toEqual(warm.analysisBasis);
      overlay.write(lateProbe, 'off-page dependency appeared');
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(first.receipt))).toBe(false);
      const stale = await session.run(({ runtime }) => runtime.routerMigrationSites({ ...input, page }));
      expect(stale.page?.cursorProblem?.kind).toBe('stale');
      expect(stale.value).toMatchObject({ rows: [], manualChecks: [] });
      const old = await session.run(({ runtime }) => runtime.routerMigrationSites({ ...input, siteId: row.siteId }));
      expect(old).toMatchObject({ result: 'invalid', value: { selectionProblem: 'site-not-found', rows: [] } });
      const fresh = await session.run(({ runtime }) => runtime.routerMigrationSites(input));
      expect(fresh.value.revision).not.toBe(revision);
      expect(fresh.value.rows[0]!.siteId).not.toBe(row.siteId);
    } finally { first.receipt.dispose(); }
  } finally { await session.dispose(); dispose(); }
}, 120_000);
