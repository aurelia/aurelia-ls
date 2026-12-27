import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';

import {
  ManagedSemanticWorkspaceOperationStaleError,
  ManagedSemanticWorkspaceSession,
  NodeSemanticRuntimeProjectInputHost,
  SemanticAppQueryKind,
  SemanticRuntimeProjectInputAuthority,
  type ManagedSemanticWorkspaceRuntimeReadFacade,
  type SemanticResourceInventoryResult,
  type SemanticRuntimeAnswer,
} from '../src/index.js';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { ResourceInventoryBuilder } from '../src/api/resource-discovery.js';
import { ResourceRecognitionProjectResult } from '../src/resources/resource-recognition-project-pass.js';

const workspaceRoot = fileURLToPath(new URL('../fixtures/pressure/resource-registration-local-templates', import.meta.url));
const sessions: ManagedSemanticWorkspaceSession[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(sessions.splice(0).map(session => session.dispose()));
});

function openSession(projectInputAuthority?: SemanticRuntimeProjectInputAuthority) {
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot, projectInputAuthority });
  sessions.push(session);
  return session;
}

async function reader(session: ManagedSemanticWorkspaceSession, mode: 'editor' | 'implicit') {
  const projectKey = mode === 'editor'
    ? await session.run(({ runtime }) => runtime.projectCandidates('default-app', 'lsp-cursor').value[0]!.projectKey)
    : undefined;
  return (
    runtime: ManagedSemanticWorkspaceRuntimeReadFacade,
    cursor: string | null = null,
    size = 8,
    includeTypeSurfaces = false,
  ) => runtime.answerAppQuery({
    kind: SemanticAppQueryKind.ResourceInventory,
    ...(projectKey == null ? {} : { projectKey }),
    templateAnalysisBreadth: 'resource-local',
    includeTypeSurfaces,
    page: { size, cursor },
    inquiryProfile: 'lsp-cursor',
    appRetention: 'retain-app',
  }) as Promise<SemanticRuntimeAnswer<SemanticResourceInventoryResult>>;
}

test.each(['implicit', 'editor'] as const)('prepares %s inventory once per managed drain, not once per page or retained app', async mode => {
  const session = openSession();
  const inventory = await reader(session, mode);
  const full = await session.run(({ runtime }) => inventory(runtime, null, 500));
  expect(full.value.completeness.localTemplates).toBeGreaterThan(0);
  const retained = session.tryAnalysisCacheOverview({}, ({ value }) => ({
    compiler: value.compactOwnershipCount, app: value.cachedAppCount,
  }));
  expect(retained).toEqual(mode === 'editor' ? { compiler: 1, app: 0 } : { compiler: 0, app: 1 });
  const headers = vi.spyOn(ResourceRecognitionProjectResult.prototype, 'readDefinitionHeaders');
  const counts = vi.spyOn(ResourceInventoryBuilder.prototype, 'completeness');

  const first = await session.run(async ({ runtime }) => {
    const rows: SemanticResourceInventoryResult['rows'][number][] = [];
    const start = await inventory(runtime);
    let page = start;
    for (;;) {
      expect(semanticRuntimeAnalysisReceiptFor(page)).not.toBeNull();
      expect(page.value.completeness).toEqual(full.value.completeness);
      rows.push(...structuredClone(page.value.rows));
      // The next window can consult a local template owner projected on an earlier page.
      Object.assign(page.value.completeness, { fullDefinitions: -1 });
      for (const row of page.value.rows) {
        if (row.sources.publicName != null) Object.assign(row.sources.publicName, { label: 'changed by caller' });
      }
      if (page.page?.nextCursor == null) break;
      page = await inventory(runtime, page.page.nextCursor);
    }
    expect(rows).toEqual(full.value.rows);
    return start;
  });
  expect(semanticRuntimeAnalysisReceiptFor(first)).toBeNull();
  expect(headers).toHaveBeenCalledTimes(1);
  expect(counts).toHaveBeenCalledTimes(1);

  // Two simultaneous callbacks on the same retained app each need their own order, even after an await.
  await Promise.all([0, 1].map(() => session.run(async ({ runtime }) => {
    const start = await inventory(runtime);
    const next = await inventory(runtime, start.page!.nextCursor);
    expect(next.value.rows).toEqual(full.value.rows.slice(8, 16));
  })));
  expect(headers).toHaveBeenCalledTimes(3);
  expect(counts).toHaveBeenCalledTimes(3);
  const resumed = await session.run(({ runtime }) => inventory(runtime, first.page!.nextCursor));
  expect(resumed.value.rows).toEqual(full.value.rows.slice(8, 16));
  expect(counts).toHaveBeenCalledTimes(4);
}, 60_000);

test.each(['implicit', 'editor'] as const)('a prepared %s order does not confer cursor authority or eliminate page currentness checks', async mode => {
  const source = path.join(workspaceRoot, 'src/main.ts');
  const changedText = readFileSync(source, 'utf8') + '\nexport const changed = true;\n';
  let changed = false;
  const session = openSession(new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
    readFile: file => changed && path.resolve(file) === source ? changedText : undefined,
    fileExists: file => changed && path.resolve(file) === source ? true : undefined,
  })));
  const inventory = await reader(session, mode);
  await session.run(async ({ runtime }) => {
    const start = await inventory(runtime);
    const mismatched = await inventory(runtime, start.page!.nextCursor, 8, true);
    expect(mismatched.page?.cursorProblem?.kind).toBe('query-mismatch');
    expect(mismatched.value.rows).toEqual([]);
  });
  await expect(session.run(async ({ runtime }) => {
    const start = await inventory(runtime);
    const read = ResourceInventoryBuilder.prototype.read;
    vi.spyOn(ResourceInventoryBuilder.prototype, 'read').mockImplementationOnce(function (
      this: ResourceInventoryBuilder, page,
    ) {
      const projection = read.call(this, page);
      changed = true;
      return projection;
    });
    return inventory(runtime, start.page!.nextCursor);
  })).rejects.toBeInstanceOf(ManagedSemanticWorkspaceOperationStaleError);
  expect(changed).toBe(true);
}, 60_000);
