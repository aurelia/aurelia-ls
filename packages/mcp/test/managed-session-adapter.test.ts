import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SemanticRuntime,
  SemanticSourceWorldCurrentnessKind,
  type SemanticRuntimeSummary,
  type SemanticSourceFilesResult,
} from '@aurelia-ls/semantic-runtime';
import {
  AureliaMcpSemanticRuntimeAdapter,
  projectDetachedAureliaMcpResponse,
} from '../src/runtime-adapter.js';
import {
  SemanticRuntimeSessionRegistry,
  SemanticRuntimeSessionRegistryDisposedError,
  SemanticRuntimeSessionRegistryReentrantOperationError,
  type SemanticRuntimeSessionRegistryOptions,
} from '../src/session-registry.js';
import { projectAureliaMcpToolResult } from '../src/tools.js';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixtureRoot = path.resolve(
  packageRoot,
  '../semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app',
);
const temporaryParent = path.join(packageRoot, '.temp');
const disposables: Array<{ dispose(): Promise<void> }> = [];
const temporaryRoots: string[] = [];
let workspaceRoot = '';

beforeEach(async () => {
  await mkdir(temporaryParent, { recursive: true });
  workspaceRoot = await mkdtemp(path.join(temporaryParent, 'managed-session-test-'));
  temporaryRoots.push(workspaceRoot);
  await cp(fixtureRoot, workspaceRoot, { recursive: true });
});

afterEach(async () => {
  const disposalOutcomes = await Promise.allSettled(
    disposables.splice(0).map((disposable) => disposable.dispose()),
  );
  const removalOutcomes = await Promise.allSettled(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  const failures = [...disposalOutcomes, ...removalOutcomes]
    .filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
    .map((outcome) => outcome.reason as unknown);
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Failed to dispose MCP test sessions or remove their temporary workspaces.');
  }
});

describe('managed MCP workspace operations', () => {
  it('rejects a Vite profile if its selected configuration changes during final projection', async () => {
    const adapter = managedAdapter();
    const workspace = await adapter.workspaceOverview({ workspaceRoot, projectPage: { size: 2 } }, projectDetachedAureliaMcpResponse);
    const projectKey = (workspace.value.value as SemanticRuntimeSummary).projects[0]!.projectKey;
    const request = { workspaceRoot, projectKey, view: 'build' } as const;
    await expect(adapter.projectConfigurations(request, async response => {
      expect(response.value.value).toMatchObject({ status: 'jit' });
      await writeFile(path.join(workspaceRoot, 'vite.config.ts'), 'export default { plugins: [] };');
      return projectDetachedAureliaMcpResponse(response);
    })).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE' });
    const fresh = await adapter.projectConfigurations(request, projectDetachedAureliaMcpResponse);
    expect(fresh.value.value).toMatchObject({ status: 'inactive', projectKey, providerModule: null });
  });

  it('keeps a first page and a malformed opaque cursor distinct in either request order', async () => {
    for (const order of [[null, 'start'], ['start', null]]) {
      const adapter = managedAdapter();
      for (const cursor of order) {
        const { value } = await adapter.appQuery({
          workspaceRoot, queryKind: 'source-files', page: { size: 1, cursor },
        }, projectDetachedAureliaMcpResponse);
        expect(value.result).toBe(cursor == null ? 'answered' : 'invalid');
        expect(value.page?.returnedRows).toBe(cursor == null ? 1 : 0);
      }
    }
  });

  it('keeps queued discovery, single and batch selectors independent of the next adapter call', async () => {
    const adapter = managedAdapter();
    const page = { size: 0 };
    const scope = { workspaceRoot, excludedWorkspaceRoots: ['old'] };
    const single = { ...scope, queryKind: 'source-files' as const, page };
    const batch = { ...scope, queries: [{ kind: 'source-files' as const, page }] };
    const pending = Promise.all([
      adapter.workspaceOverview({ ...scope, projectPage: page }, projectDetachedAureliaMcpResponse),
      adapter.appQuery(single, projectDetachedAureliaMcpResponse),
      adapter.appQueryBatch(batch, projectDetachedAureliaMcpResponse),
    ]);
    // Reuse the same input objects before the registry gate admits the reads.
    scope.excludedWorkspaceRoots[0] = 'new';
    page.size = 2;
    batch.queries.push({ kind: 'source-files', page });
    const [discovery, answer, many] = await pending;
    const none = { returnedRows: 0, nextCursor: expect.any(String) };
    expect(discovery.value.page).toMatchObject(none);
    expect(answer.value.page).toMatchObject(none);
    expect(many.value.value).toMatchObject({ rows: [{ answer: { page: none } }] });
    for (const result of [discovery, answer, many]) {
      expect(result.workspaceDescriptor?.excludedWorkspaceRoots).toEqual([path.join(workspaceRoot, 'old')]);
    }
    const next = await adapter.appQuery(single, projectDetachedAureliaMcpResponse);
    expect(next.workspaceDescriptor?.excludedWorkspaceRoots).toEqual([path.join(workspaceRoot, 'new')]);
    expect(next.value.page?.returnedRows).toBe(2);
  });

  it('reports the requested batch depth when the same app-world-free rows are reused', async () => {
    const adapter = managedAdapter();
    for (const analysisDepth of ['runtime-topology', 'binding-observation', 'runtime-topology'] as const) {
      const { value } = await adapter.appQueryBatch({
        workspaceRoot, analysisDepth, queries: [{ kind: 'source-files', page: { size: 1 } }],
      }, projectDetachedAureliaMcpResponse);
      expect(value.value).toMatchObject({ analysisDepth, appWorldOpened: false });
    }
  });

  it('forwards explicit application entrypoint policy through single and batch answers', async () => {
    const adapter = managedAdapter();
    const applicationEntrypointPolicy = 'aggregate-independent-graphs' as const;

    const single = await adapter.appQuery({
      workspaceRoot,
      queryKind: 'app-topology',
      applicationEntrypointPolicy,
    }, projectDetachedAureliaMcpResponse);
    expect(single.value.applicationEntrypointPolicy).toBe(applicationEntrypointPolicy);

    const batch = await adapter.appQueryBatch({
      workspaceRoot,
      applicationEntrypointPolicy,
      queries: [{ kind: 'app-topology' }],
    }, projectDetachedAureliaMcpResponse);
    expect(batch.value.applicationEntrypointPolicy).toBe(applicationEntrypointPolicy);
    expect((batch.value.value as { rows?: Array<{ answer?: { applicationEntrypointPolicy?: string } }> })
      .rows?.[0]?.answer?.applicationEntrypointPolicy).toBe(applicationEntrypointPolicy);
  });

  it('reconciles added source membership without a manual cache clear', async () => {
    const adapter = managedAdapter();
    const before = await adapter.workspaceOverview(
      { workspaceRoot },
      projectDetachedAureliaMcpResponse,
    );
    const beforeRevision = before.value.analysisBasis?.sourceWorldRevision;
    expect(beforeRevision).toBeTypeOf('string');

    await writeFile(
      path.join(workspaceRoot, 'src', 'added-by-managed-mcp-test.ts'),
      'export class AddedByManagedMcpTest {}\n',
      'utf8',
    );

    const after = await adapter.workspaceOverview(
      { workspaceRoot },
      projectDetachedAureliaMcpResponse,
    );
    expect(after.value.analysisBasis?.sourceWorldRevision).not.toBe(beforeRevision);
  });

  it('runs the final projector once and surfaces typed stale when an observed source changes', async () => {
    const adapter = managedAdapter();
    const sourceFile = path.join(workspaceRoot, 'src', 'my-app.html');
    let projectorCalls = 0;

    await expect(adapter.templateDiagnostics({
      workspaceRoot,
      sourceFile: { filePath: 'src/my-app.html' },
    }, async (response) => {
      projectorCalls += 1;
      await writeFile(sourceFile, '<template>changed during projection</template>\n', 'utf8');
      return projectAureliaMcpToolResult(response);
    })).rejects.toMatchObject({
      code: 'SEMANTIC_RUNTIME_OPERATION_STALE',
      reason: 'analysis-basis-changed',
    });
    expect(projectorCalls).toBe(1);

    await expect(adapter.templateDiagnostics(
      { workspaceRoot, sourceFile: { filePath: 'src/my-app.html' } },
      projectAureliaMcpToolResult,
    )).resolves.toMatchObject({ structuredContent: { tool: 'aurelia_template_diagnostics' } });
  });

  it('publishes one fresh MCP incarnation when a nested package marker appears during projection', async () => {
    const adapter = managedAdapter();
    const nestedRoot = path.join(workspaceRoot, 'src', 'nested-app');
    const nestedSource = path.join(nestedRoot, 'main.ts');
    const markerFile = path.join(nestedRoot, 'package.json');
    await mkdir(nestedRoot, { recursive: true });
    await writeFile(
      nestedSource,
      "import { Aurelia } from 'aurelia';\nexport const nestedApp = new Aurelia();\n",
      'utf8',
    );

    const summary = vi.spyOn(SemanticRuntime.prototype, 'summary');
    const retire = vi.spyOn(SemanticRuntime.prototype, 'retireWorkspaceIncarnation');

    try {
      const baseline = await adapter.workspaceOverview(
        { workspaceRoot, projectPage: { size: 10 } },
        projectDetachedAureliaMcpResponse,
      );
      const baselineRuntime = summary.mock.contexts.at(-1);
      const baselineSummary = baseline.value.value as SemanticRuntimeSummary;
      expect(baselineRuntime).toBeDefined();
      expect(baselineSummary.projects.map((project) => project.rootDir))
        .not.toContain(path.normalize(nestedRoot));

      let projectorCalls = 0;
      await expect(adapter.workspaceOverview(
        { workspaceRoot, projectPage: { size: 10 } },
        async (response) => {
          projectorCalls += 1;
          await writeFile(markerFile, JSON.stringify({
            name: 'managed-mcp-nested-app',
            private: true,
            type: 'module',
            dependencies: { aurelia: '^2.0.0-rc.2' },
          }), 'utf8');
          return projectDetachedAureliaMcpResponse(response);
        },
      )).rejects.toMatchObject({
        code: 'SEMANTIC_RUNTIME_OPERATION_STALE',
        reason: 'source-world-changed',
        currentnessKind: SemanticSourceWorldCurrentnessKind.FreshBootRequired,
        previousSourceWorldRevision: baseline.value.analysisBasis?.sourceWorldRevision,
      });
      expect(projectorCalls).toBe(1);
      expect(summary.mock.contexts.at(-1)).toBe(baselineRuntime);

      const replacement = await adapter.workspaceOverview(
        { workspaceRoot, projectPage: { size: 10 } },
        projectDetachedAureliaMcpResponse,
      );
      const replacementRuntime = summary.mock.contexts.at(-1);
      expect(replacementRuntime).toBeDefined();
      expect(replacementRuntime).not.toBe(baselineRuntime);
      expect(replacement.value.analysisBasis?.sourceWorldRevision)
        .not.toBe(baseline.value.analysisBasis?.sourceWorldRevision);
      expect(new Set(summary.mock.contexts)).toEqual(new Set([baselineRuntime!, replacementRuntime!]));

      const replacementSummary = replacement.value.value as SemanticRuntimeSummary;
      const nestedProject = replacementSummary.projects.find(
        (project) => project.rootDir === path.normalize(nestedRoot),
      );
      expect(nestedProject).toMatchObject({
        rootDir: path.normalize(nestedRoot),
        admissionOrigins: [{
          kind: 'package-json-marker',
          sourceFilePath: path.normalize(markerFile),
          viaProjectRootHintDir: null,
        }],
      });

      const owned = await adapter.appQuery(
        {
          workspaceRoot,
          projectKey: nestedProject?.projectKey,
          queryKind: 'source-files',
          page: { size: 20 },
        },
        projectDetachedAureliaMcpResponse,
      );
      const ownedSources = owned.value.value as SemanticSourceFilesResult;
      expect(ownedSources.rows).toContainEqual(expect.objectContaining({
        projectKey: nestedProject?.projectKey,
        path: 'main.ts',
      }));

      const reused = await adapter.workspaceOverview(
        { workspaceRoot, projectPage: { size: 10 } },
        projectDetachedAureliaMcpResponse,
      );
      expect(summary.mock.contexts.at(-1)).toBe(replacementRuntime);
      expect(reused.value.analysisBasis?.sourceWorldRevision)
        .toBe(replacement.value.analysisBasis?.sourceWorldRevision);
      expect(retire.mock.contexts.filter((runtime) => runtime === baselineRuntime)).toHaveLength(1);
      expect(retire.mock.contexts).not.toContain(replacementRuntime);
    } finally {
      summary.mockRestore();
      retire.mockRestore();
    }
  });

  it('detaches executable receipt symbols before invoking the final MCP projector', async () => {
    const adapter = managedAdapter();
    let projectorInputSymbols = -1;
    const result = await adapter.workspaceOverview(
      { workspaceRoot },
      (response) => {
        projectorInputSymbols = countSymbols(response);
        return projectAureliaMcpToolResult(response);
      },
    );

    expect(projectorInputSymbols).toBe(0);
    expect(countSymbols(result)).toBe(0);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(result.structuredContent).toMatchObject({
      tool: 'aurelia_workspace_overview',
      workspaceRoot,
    });
  });

  it('does not boot a cache selector and keeps descriptor-distinct sessions isolated', async () => {
    const registry = managedRegistry();
    const adapter = managedAdapter(registry);
    const empty = await adapter.analysisCacheOverview(
      { workspace: { workspaceRoot } },
      projectDetachedAureliaMcpResponse,
    );
    expect(empty.value).toMatchObject({
      totalSessions: 0,
      matchingSessions: 0,
      process: { cacheScope: 'process', authority: 'semantic-runtime-process' },
    });
    const emptyClearOperations = empty.value.process.typeSystemDependencyCache.clearOperations;
    const emptyClear = await adapter.clearAnalysisCache({
      workspace: { workspaceRoot },
      typeSystemDependencyCacheClearPolicy: 'all',
    }, projectDetachedAureliaMcpResponse);
    expect(emptyClear.value).toMatchObject({
      totalSessions: 0,
      matchingSessions: 0,
      process: { authority: 'semantic-runtime-process', policy: 'all' },
    });
    const afterEmptyClear = await adapter.analysisCacheOverview(
      { workspace: { workspaceRoot } },
      projectDetachedAureliaMcpResponse,
    );
    expect(afterEmptyClear.value.totalSessions).toBe(0);
    expect(afterEmptyClear.value.matchingSessions).toBe(0);
    expect(afterEmptyClear.value.process.typeSystemDependencyCache.clearOperations)
      .toBe(emptyClearOperations + 1);

    await adapter.workspaceOverview({ workspaceRoot }, projectDetachedAureliaMcpResponse);
    await adapter.workspaceOverview({
      workspaceRoot,
      projectRootHints: [workspaceRoot],
    }, projectDetachedAureliaMcpResponse);

    let overviewProjectorSymbols = -1;
    const all = await adapter.analysisCacheOverview({}, (response) => {
      overviewProjectorSymbols = countSymbols(response);
      return projectDetachedAureliaMcpResponse(response);
    });
    expect(overviewProjectorSymbols).toBe(0);
    expect(all.value.totalSessions).toBe(2);
    expect(all.value.matchingSessions).toBe(2);
    expect(all.value.process?.cacheScope).toBe('process');
    expect(all.value.sessions.every((session) =>
      !Object.hasOwn(session.analysisCache?.value ?? {}, 'typeSystemDependencyCache')
      && !Object.hasOwn(session.analysisCache?.value ?? {}, 'processMemory')
    )).toBe(true);

    const exact = await adapter.analysisCacheOverview(
      { workspace: { workspaceRoot } },
      projectDetachedAureliaMcpResponse,
    );
    expect(exact.value.matchingSessions).toBe(1);
    expect(exact.value.sessions[0]?.workspaceDescriptor.projectTopology).toMatchObject({
      kind: 'discover',
      projectRootHints: [],
    });
    const exactClear = await adapter.clearAnalysisCache(
      { workspace: { workspaceRoot } },
      projectDetachedAureliaMcpResponse,
    );
    expect(exactClear.value.totalSessions).toBe(2);
    expect(exactClear.value.matchingSessions).toBe(1);
    expect(exactClear.value.sessions[0]?.workspaceDescriptor.projectTopology).toMatchObject({
      kind: 'discover',
      projectRootHints: [],
    });
  });

  it('applies process-global clear once and retries it after an earlier session clear fails', async () => {
    const registry = managedRegistry();
    const adapter = managedAdapter(registry);
    await adapter.workspaceOverview({ workspaceRoot }, projectDetachedAureliaMcpResponse);
    await adapter.workspaceOverview({
      workspaceRoot,
      projectRootHints: [workspaceRoot],
    }, projectDetachedAureliaMcpResponse);

    const before = await adapter.analysisCacheOverview({}, projectDetachedAureliaMcpResponse);
    const beforeClearOperations = before.value.process?.typeSystemDependencyCache.clearOperations ?? 0;
    let clearProjectorSymbols = -1;
    const firstClear = await adapter.clearAnalysisCache(
      { typeSystemDependencyCacheClearPolicy: 'all' },
      (response) => {
        clearProjectorSymbols = countSymbols(response);
        return projectDetachedAureliaMcpResponse(response);
      },
    );
    expect(clearProjectorSymbols).toBe(0);
    expect(firstClear.value.process).toMatchObject({ cacheScope: 'process', policy: 'all' });
    expect(firstClear.value.sessions.every((session) =>
      !Object.hasOwn(session.analysisCacheClear?.value ?? {}, 'typeSystemDependencyCacheClearPolicy')
      && !Object.hasOwn(session.analysisCacheClear?.value ?? {}, 'clearedTypeSystemDependencySourceFiles')
    )).toBe(true);
    const after = await adapter.analysisCacheOverview({}, projectDetachedAureliaMcpResponse);
    expect(after.value.process?.typeSystemDependencyCache.clearOperations).toBe(beforeClearOperations + 1);

    const entries = registryEntries(registry);
    const firstSession = entries[0]?.session;
    const secondSession = entries[1]?.session;
    expect(firstSession).toBeDefined();
    expect(secondSession).toBeDefined();
    vi.spyOn(firstSession!, 'clearAnalysisCache').mockRejectedValueOnce(new Error('synthetic first clear failure'));
    const secondClear = vi.spyOn(secondSession!, 'clearAnalysisCache');

    const retried = await adapter.clearAnalysisCache(
      { typeSystemDependencyCacheClearPolicy: 'all' },
      projectDetachedAureliaMcpResponse,
    );
    expect(retried.value.sessions[0]?.runtimeState).toBe('failed');
    expect(retried.value).toMatchObject({ failedSessions: 1, pendingReconciliations: 0 });
    expect(retried.value.summary).toContain('1 of 2 session clears failed');
    const reply = projectAureliaMcpToolResult(retried);
    expect(reply.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('1 of 2 session clears failed') });
    expect(retried.value.displayText).toContain('Remaining in successful sessions only');
    expect(retried.value.displayText).not.toContain('Remaining in selected sessions: 0');
    expect(secondClear.mock.calls[0]?.[0]).toEqual({});
    expect(retried.value.process).toMatchObject({
      authority: 'semantic-runtime-process',
      policy: 'all',
    });
    const afterRetried = await adapter.analysisCacheOverview({}, projectDetachedAureliaMcpResponse);
    expect(afterRetried.value.process.typeSystemDependencyCache.clearOperations)
      .toBe(after.value.process.typeSystemDependencyCache.clearOperations + 1);
    // The failed session may recover. A change since the preceding read
    // also means this clear is not a report about a freshly opened graph.
    await writeFile(path.join(workspaceRoot, 'src', 'late.ts'), 'export const late = true;');
    const completed = await adapter.clearAnalysisCache({}, projectDetachedAureliaMcpResponse);
    expect(completed.value.sessions.map(row => row.runtimeState)).toEqual(['ready', 'ready']);
    expect(completed.value.sessions.map(row => row.operationOutcome?.status))
      .toEqual(['reconciliation-pending', 'reconciliation-pending']);
    expect(completed.value).toMatchObject({ failedSessions: 0, pendingReconciliations: 2 });
    expect(completed.value.displayText).toContain('2 session(s) pending source reconciliation');
    expect(completed.value.summary).not.toContain('failed');
    const fresh = await adapter.analysisCacheOverview({}, projectDetachedAureliaMcpResponse);
    expect(fresh.value.sessions.map(row => row.runtimeState)).toEqual(['ready', 'ready']);
    const current = await adapter.clearAnalysisCache({}, projectDetachedAureliaMcpResponse);
    expect(current.value.displayText).not.toContain('pending source reconciliation');
  });

  it('drains shared work before clear and disposal and rejects admission after disposal begins', async () => {
    const registry = managedRegistry();
    await writeFile(
      path.join(workspaceRoot, 'src', 'process-cache-dependency.ts'),
      "import type { CompilerOptions } from 'typescript';\nexport const compilerOptions: CompilerOptions = {};\n",
      'utf8',
    );
    await registry.run({ workspaceRoot }, async (context) => {
      await context.runtime.answerAppQuery({
        kind: 'template-diagnostics',
        sourceFile: { filePath: 'src/my-app.html' },
        inquiryProfile: 'mcp-orientation',
        typeSystemDependencyCacheClearPolicy: 'preserve',
      });
    });
    const firstReader = deferred<void>();
    const releaseFirstReader = deferred<void>();
    const active = registry.run({ workspaceRoot }, async (context) => {
      context.runtime.summary();
      firstReader.resolve();
      await releaseFirstReader.promise;
      return 'reader-complete';
    });
    await firstReader.promise;

    let clearSettled = false;
    const clear = registry.clearAnalysisCache(undefined, {}, (value) => value)
      .finally(() => { clearSettled = true; });
    await nextTurn();
    expect(clearSettled).toBe(false);
    releaseFirstReader.resolve();
    await expect(active).resolves.toBe('reader-complete');
    await expect(clear).resolves.toMatchObject({ matchingSessions: 1 });
    const beforeDisposal = await registry.overview(undefined, {}, (value) => value);
    const beforeDisposalProcessClears = beforeDisposal.process.typeSystemDependencyCache.clearOperations;
    const beforeDisposalProcessEntries = beforeDisposal.process.typeSystemDependencyCache.entries;
    expect(beforeDisposalProcessEntries).toBeGreaterThan(0);

    const secondReader = deferred<void>();
    const releaseSecondReader = deferred<void>();
    const secondActive = registry.run({ workspaceRoot }, async (context) => {
      context.runtime.summary();
      secondReader.resolve();
      await releaseSecondReader.promise;
    });
    await secondReader.promise;
    let disposalSettled = false;
    const disposal = registry.disposeAll().finally(() => { disposalSettled = true; });
    await nextTurn();
    expect(disposalSettled).toBe(false);
    expect(() => registry.run({ workspaceRoot }, () => undefined)).toThrow(
      SemanticRuntimeSessionRegistryDisposedError,
    );
    releaseSecondReader.resolve();
    await secondActive;
    await disposal;

    const emptyObserver = managedRegistry();
    const afterDisposal = await emptyObserver.overview(undefined, {}, (value) => value);
    expect(afterDisposal.totalSessions).toBe(0);
    expect(afterDisposal.process.typeSystemDependencyCache.entries).toBe(beforeDisposalProcessEntries);
    expect(afterDisposal.process.typeSystemDependencyCache.clearOperations)
      .toBe(beforeDisposalProcessClears);

    const explicitProcessClear = await emptyObserver.clearAnalysisCache(
      undefined,
      { typeSystemDependencyCacheClearPolicy: 'all' },
      (value) => value,
    );
    expect(explicitProcessClear).toMatchObject({
      totalSessions: 0,
      matchingSessions: 0,
      process: { authority: 'semantic-runtime-process', policy: 'all' },
    });
    const afterExplicitProcessClear = await emptyObserver.overview(undefined, {}, (value) => value);
    expect(afterExplicitProcessClear.process.typeSystemDependencyCache.entries).toBe(0);
    expect(afterExplicitProcessClear.process.typeSystemDependencyCache.clearOperations)
      .toBe(beforeDisposalProcessClears + 1);
  });

  it('rejects registry data and control nesting across a macrotask but admits the lineage after egress', async () => {
    const registry = managedRegistry();
    let descendant!: Promise<unknown>;
    const nestedOverviewProjector = vi.fn((value: unknown) => value);
    const nestedClearProjector = vi.fn((value: unknown) => value);

    await expect(registry.run({ workspaceRoot }, async () => {
      await nextTurn();
      await expect(registry.run({ workspaceRoot }, () => 'nested'))
        .rejects.toBeInstanceOf(SemanticRuntimeSessionRegistryReentrantOperationError);
      await expect(registry.overview(undefined, {}, nestedOverviewProjector))
        .rejects.toBeInstanceOf(SemanticRuntimeSessionRegistryReentrantOperationError);
      await expect(registry.clearAnalysisCache(undefined, {}, nestedClearProjector))
        .rejects.toBeInstanceOf(SemanticRuntimeSessionRegistryReentrantOperationError);
      await expect(registry.dispose({ workspaceRoot }))
        .rejects.toBeInstanceOf(SemanticRuntimeSessionRegistryReentrantOperationError);
      expect(() => registry.disposeAll())
        .toThrow(SemanticRuntimeSessionRegistryReentrantOperationError);
      descendant = new Promise((resolve, reject) => {
        setImmediate(() => {
          registry.overview(undefined, {}, (value) => value).then(resolve, reject);
        });
      });
      return 'outer-complete';
    })).resolves.toBe('outer-complete');

    expect(nestedOverviewProjector).not.toHaveBeenCalled();
    expect(nestedClearProjector).not.toHaveBeenCalled();
    await expect(descendant).resolves.toMatchObject({
      totalSessions: 1,
      matchingSessions: 1,
    });
  });

  it('rejects caller-owned store namespaces and project input authorities at runtime', async () => {
    const registry = managedRegistry();
    const withStoreKey = {
      workspaceRoot,
      storeKey: 'caller-owned',
    } as unknown as SemanticRuntimeSessionRegistryOptions;
    await expect(registry.run(withStoreKey, () => undefined))
      .rejects.toThrow('do not supply storeKey');

    const withProjectInputAuthority = {
      workspaceRoot,
      projectInputAuthority: {},
    } as unknown as SemanticRuntimeSessionRegistryOptions;
    await expect(registry.run(withProjectInputAuthority, () => undefined))
      .rejects.toThrow('do not supply projectInputAuthority');
  });
});

function managedRegistry(): SemanticRuntimeSessionRegistry {
  const registry = new SemanticRuntimeSessionRegistry();
  disposables.push({ dispose: () => registry.disposeAll() });
  return registry;
}

function managedAdapter(
  registry = new SemanticRuntimeSessionRegistry(),
): AureliaMcpSemanticRuntimeAdapter {
  const adapter = new AureliaMcpSemanticRuntimeAdapter(registry);
  disposables.push(adapter);
  return adapter;
}

interface SessionEntryProbe {
  readonly key: string;
  readonly descriptor: unknown;
  readonly session: {
    clearAnalysisCache: (...args: unknown[]) => Promise<unknown>;
  };
}

function registryEntries(registry: SemanticRuntimeSessionRegistry): SessionEntryProbe[] {
  const sessions = (registry as unknown as { readonly sessions: Map<string, SessionEntryProbe> }).sessions;
  return [...sessions.values()].sort((left, right) => left.key.localeCompare(right.key));
}

function countSymbols(value: unknown, seen = new Set<object>()): number {
  if (value == null || typeof value !== 'object' || seen.has(value)) {
    return 0;
  }
  seen.add(value);
  return Object.getOwnPropertySymbols(value).length
    + Object.values(value as Record<string, unknown>)
      .reduce<number>((total, child) => total + countSymbols(child, seen), 0);
}

function deferred<TValue>() {
  let resolve!: (value: TValue | PromiseLike<TValue>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<TValue>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
