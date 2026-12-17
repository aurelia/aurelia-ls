import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ManagedSemanticWorkspaceSession } from '../src/index.js';
import { copiedRouterReviewApp, declarations, routerReviewApp } from './support/router-review-app.js';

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

test('a matched router JS entry cannot establish a changed declaration surface', async () => {
  const app = copiedRouterReviewApp();
  const file = path.join(app.root, 'app.ts');
  const field = path.join(app.router, 'dist/types/route-tree.d.ts');
  const entry = path.join(app.router, 'dist/types/index.d.ts');
  const original = readFileSync(field, 'utf8');
  const exports = readFileSync(entry, 'utf8');
  const release = '2.0.0-rc.2';
  app.save('app.ts', `import type { RouteNode as Next } from '@aurelia/router';
import { IContextRouter as Context } from '@aurelia/router';
` + declarations.replace('class Archive {}', `class Archive {
    loading(_: unknown, page: Next) {
      page.title = 'Archive'; page['title'] = 'Old'; page.title = () => 'Archive';
    }
    canUnload() { return false; }
  }`));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const read = () => session.runWithReceipt(({ runtime }) => {
    const projectKey = runtime.summary({ projectPage: { size: 1 } }).value.projects[0]!.projectKey;
    const answer = runtime.frameworkReport({ projectKey, compareTo: release });
    expect(answer.value.active.packages.find(pkg => pkg.name === '@aurelia/router' && pkg.kind === 'value')?.build?.state)
      .toBe('matched');
    return assessFrameworkMigration(answer).rows.filter(row => row.source);
  });
  const issued: { dispose(): void }[] = [];
  const capture = async () => {
    const result = await read();
    issued.push(result.receipt);
    return result;
  };
  try {
    const active = await capture();
    const titles = (rows: typeof active.value) => rows.filter(row => row.rule === title)
      .sort((a, b) => a.source!.start - b.source!.start);
    const healthy = ['unchanged', 'unchanged', 'unchanged'];
    expect(titles(active.value).map(r => r.status)).toEqual(healthy);
    const readonly = original.replace(/^(\s*)title:/mu, '$1readonly title:');
    expect(readonly).not.toEqual(original);
    writeFileSync(field, readonly);
    const program = ts.createProgram([file], {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [], skipLibCheck: true, noEmit: true,
    });
    expect(program.getSemanticDiagnostics(program.getSourceFile(file)).filter(issue => issue.code === 2540)).toHaveLength(3);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(active.receipt))).toBe(false);
    const patched = await capture();
    expect(titles(patched.value)).toHaveLength(3);
    for (const row of titles(patched.value)) {
      expect(row).toMatchObject({ status: 'unknown', before: expect.stringContaining('readonly'),
        after: expect.stringContaining('allows assigning') });
    }
    expect(patched.value.find(row => row.rule === cancellation)?.status).toBe('unchanged');
    expect(patched.value.find(row => row.rule === 'router.link')?.status).toBe('unchanged');
    writeFileSync(field, original.replace(/^(\s*)title:.*$/mu, '$1title: number;'));
    expect(titles((await capture()).value).map(r => r.status)).toEqual(['unknown', 'unknown', 'unknown']);
    writeFileSync(field, original.replace(/^(\s*)title:.*$/mu, '$1title: string;'));
    expect(titles((await capture()).value).map(r => r.status)).toEqual(['unchanged', 'unchanged', 'unknown']);
    writeFileSync(field, original);
    expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(patched.receipt))).toBe(false);
    writeFileSync(entry, exports.replace('IContextRouter,', ''));
    const missing = await capture();
    expect(missing.value.find(row => row.rule === 'router.context')).toMatchObject({
      status: 'unknown', before: expect.stringContaining('resolved declarations'),
    });
    expect(titles(missing.value).map(r => r.status)).toEqual(healthy);
    writeFileSync(entry, exports);
    expect((await capture()).value).toEqual(active.value);
  } finally {
    for (const receipt of issued) receipt.dispose();
    await session.dispose();
    app.dispose();
  }
}, 120_000);
