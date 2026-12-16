import { expect, test, vi } from 'vitest';
import { LATEST_ROUTER_MIGRATION_TARGET } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

test('rejects unusable selectors before workspace admission can mask the error with a chooser', async () => {
  const app = routerReviewApp();
  const registry = new SemanticRuntimeSessionRegistry();
  const run = vi.spyOn(registry, 'run').mockRejectedValue(new Error('unexpected project selection'));
  const tasks = aureliaTaskOperations(registry);
  const filePath = 'app.html';
  const compareTo = LATEST_ROUTER_MIGRATION_TARGET;
  const cases: [string, object, RegExp][] = [
    ['explain', { filePath }, /offset/u],
    ['explain', { filePath, line: 2 }, /character/u],
    ['rename', { filePath, offset: 0, line: 0, character: 0 }, /not both/u],
    ['check', { view: 'summary', since: 'other' }, /since/u],
    ['check', { view: 'baseline', page: { size: 0 } }, /baseline/u],
    ['map', { filePath, view: 'files' }, /features/u],
    ['migration', { compareTo, area: 'i18n' }, /routing only/u],
    ['migration', { compareTo, offset: 0 }, /filePath/u],
    ['migration', { compareTo, detail: 'full' }, /siteId/u],
    ['migration', { compareTo: 'installed', view: 'navigation' }, /router proposal/u],
    ['migration', { compareTo: 'installed', rowId: 'finding', filePath }, /rowId/u],
  ];
  try {
    for (const [name, input, message] of cases) {
      const task = tasks.find(t => t.name === 'aurelia_' + name)!;
      await expect(task.invoke({ workspaceRoot: app.root, ...input })).rejects.toThrow(message);
    }
    expect(run).not.toHaveBeenCalled();
  } finally {
    run.mockRestore();
    await registry.disposeAll();
    app.dispose();
  }
});
