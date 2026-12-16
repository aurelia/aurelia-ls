import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a fresh runtime cannot spend a previous issuer’s app, project or workspace cursors', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('aurelia.project.json', '{"version":1}');
  save('app.html', '<p>${missing} ${notHere}</p>');
  const open = () => createSemanticRuntime({ workspaceRoot: root, storeKey: 'same-store-name' });
  const options = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
  const check = {
    kind: 'app-diagnostics', sourceFile: { filePath: 'app.html' }, page: { size: 1 },
  } as const;
  const source = { kind: 'source-files', page: { size: 1 } } as const;
  const stale = { result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } } };
  const first = await open();
  try {
    const app = await first.answerAppQuery({ ...options, ...check });
    expect(app.page).toMatchObject({ totalRows: 2, nextCursor: expect.any(String) });
    const sources = await first.answerAppQuery({ ...options, ...source });
    const summary = first.summary({ projectPage: { size: 0 } });
    const config = first.nativeProjectConfigurations({ page: { size: 0 } });
    const after = (cursor: string | null) => {
      expect(cursor).toEqual(expect.any(String));
      return { size: 1, cursor: cursor! };
    };
    const more = { ...check, page: after(app.page!.nextCursor) };
    const moreSources = { ...source, page: after(sources.page!.nextCursor) };
    const moreProjects = { projectPage: after(summary.page!.nextCursor) };
    const moreConfigs = { page: after(config.page!.nextCursor) };
    expect(await first.answerAppQuery({ ...options, ...more })).toMatchObject({
      result: 'answered', page: { returnedRows: 1, exhausted: true },
    });
    expect((await first.answerAppQuery({ ...options, ...moreSources })).result).toBe('answered');
    expect(first.summary(moreProjects).result).toBe('answered');
    expect(first.nativeProjectConfigurations(moreConfigs).result).toBe('answered');
    first.retireWorkspaceIncarnation();

    // Same inputs and local run counters; a content receipt is portable but a page is not.
    const same = await open();
    try {
      const current = await same.answerAppQuery({ ...options, ...check });
      expect(current.analysisBasis).toEqual(app.analysisBasis);
      expect(current.value).toEqual(app.value);
      expect(await same.answerAppQuery({ ...options, ...more })).toMatchObject(stale);
      expect(same.summary(moreProjects)).toMatchObject(stale);
      expect(same.nativeProjectConfigurations(moreConfigs)).toMatchObject(stale);
      expect(await same.answerAppQuery({ ...options, ...moreSources })).toMatchObject(stale);
    } finally { same.retireWorkspaceIncarnation(); }

    save('app.html', '<p>${third} ${fresh} ${more}</p>');
    save('extra.ts', 'export const added = true');
    const changed = await open();
    try {
      const batch = await changed.answerAppQueries({ ...options, queries: [more] });
      expect(batch.value.rows[0]!.answer).toMatchObject(stale);
      const files = await changed.answerAppQueries({ ...options, queries: [moreSources] });
      expect(files.value.rows[0]!.answer).toMatchObject(stale);
      const restart = await changed.answerAppQuery({ ...options, ...check });
      expect(restart.page).toMatchObject({ totalRows: 3, nextCursor: expect.any(String) });
      expect(await changed.answerAppQuery({ ...options, ...check, page: after(restart.page!.nextCursor) }))
        .toMatchObject({ result: 'answered', page: { returnedRows: 1, totalRows: 3 } });
    } finally { changed.retireWorkspaceIncarnation(); }
  } finally { dispose(); }
}, 60_000);
