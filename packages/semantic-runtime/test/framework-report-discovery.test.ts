import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('framework inspection and comparison qualify the observed subset when discovery stops', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('z-unvisited.html', '<p>Not among the first four admissions</p>');
  const projectKey = 'app';
  const inspect = async (maxFiles: number) => {
    const runtime = await createSemanticRuntime({
      workspaceRoot: root, projects: [{ rootDir: root, projectKey, sourceDiscoveryOptions: { maxFiles } }],
    });
    try {
      const request = { projectKey, inquiryProfile: 'mcp-orientation' } as const;
      const active = runtime.frameworkReport(request);
      const comparison = runtime.frameworkReport({ ...request, compareTo: '2.0.0-rc.1' });
      expect(comparison.value.proposed?.profile).toBe('2.0.0-rc.1');
      expect(comparison.value.active).toEqual(active.value.active);
      return [active, comparison];
    } finally { runtime.retireWorkspaceIncarnation(); }
  };
  try {
    const full = await inspect(64);
    const subset = await inspect(4);
    for (const [index, report] of subset.entries()) {
      expect(full[index]!.coverage).not.toBe('truncated');
      expect(report.value).toEqual(full[index]!.value);
      expect(report).toMatchObject({ result: 'answered', coverage: 'truncated' });
    }
  } finally { dispose(); }
}, 60_000);
