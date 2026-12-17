import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const cancellation = 'router.cancel-context';
const title = 'router.node-title';
const source = `import type { RouteNode as Page } from '@aurelia/router';
class Policy {
  async canUnload() { return false; }
}
@customElement({ name: 'embedded-note', template: '' })
class Note extends Policy {
  loading(_: unknown, page: Page) { page.title = 'Embedded'; }
}
` + declarations
  .replace('class Archive {}', `class Archive {
    static canUnload() { return false; }
    loading(_: unknown, page: Page) {
      { const page = { title: '' }; page.title = 'Local'; }
      page.title = 'Archive';
    }
    canUnload = async () => !this.dirty;
    dirty = false;
  }`)
  .replace('class Report {}', `class Report extends Policy {
    async canUnload() { if (false) return false; return true; }
    loading(_: unknown, page: { title: string }) { page.title = 'Other contract'; }
  }`)
  .replace('class Item {}', `class Item {
    canUnload = () => Promise.resolve(true);
    loading(_: unknown, page: any) { page.title = 'Untyped'; }
    show(_: unknown, page: Page) { page.title = 'Ordinary method'; }
  }`)
  .replace('class App {}', `class App {
    canUnload() { return false; }
    loading(_: unknown, page: Page) { page.title = 'Root'; }
  }`);

test('separate a possible route veto from a typed title write, not similarly named members', async () => {
  const app = routerReviewApp();
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: '2.0.0-rc.0' | '2.0.0-rc.1' | '2.0.0-rc.2') =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows
        .filter(row => row.source && (row.rule === cancellation || row.rule === title));
    const filePath = path.join(app.root, 'app.ts');
    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1'] as const) {
      const rows = review(target);
      expect(rows).toHaveLength(2);
      const start = source.indexOf("page.title = 'Archive'");
      expect(rows.find(row => row.rule === title)).toMatchObject({
        status: 'changed', area: 'routing', source: { filePath, start, end: start + 'page.title'.length },
        before: expect.stringContaining('allows assigning'), after: expect.stringContaining('readonly'),
      });
      const guard = source.indexOf('canUnload =');
      expect(rows.find(row => row.rule === cancellation)).toMatchObject({
        status: 'changed', area: 'routing', source: { filePath, start: guard, end: guard + 'canUnload'.length },
        before: expect.stringContaining('restores'), after: expect.stringContaining('can disagree'),
      });
    }
    expect(review('2.0.0-rc.2').map(row => row.status)).toEqual(['unchanged', 'unchanged']);
    app.save('app.ts', source.replace("{id:'reports',path:'archive',component:Archive},", ''));
    expect(review('2.0.0-rc.1')).toEqual([]);
    app.save('app.ts', source);
    expect(review('2.0.0-rc.1')).toHaveLength(2);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
