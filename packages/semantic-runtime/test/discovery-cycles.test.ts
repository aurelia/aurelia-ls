import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { resolveSemanticSourceWorld } from '../src/boot/source-world.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { declarations, links, routerReviewApp } from './support/router-review-app.js';

const fixtures: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

function fixture() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-path-'));
  fixtures.push(parent);
  const root = path.join(parent, 'workspace');
  fs.mkdirSync(root);
  const file = (name: string) => path.join(root, name);
  const save = (name: string, value = '') => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), value);
  };
  const link = (name: string, target: string) =>
    fs.symlinkSync(file(target), file(name), process.platform === 'win32' ? 'junction' : 'dir');
  return { root, file, save, link };
}

test('a back edge consumes no file slots, without deduplicating sibling aliases or their project markers', () => {
  const { root, save, link } = fixture();
  save('src/app.ts');
  link('alias', 'src');
  link('src/back', 'src');
  const bounded = resolveSemanticSourceWorld({
    rootDir: root, projects: [{ rootDir: root, sourceDiscoveryOptions: { maxFiles: 8 } }],
  });
  expect(bounded.projects[0]!.sourceFiles.map(f => f.path)).toEqual(['alias/app.ts', 'src/app.ts']);
  expect(bounded.projects[0]!.sourceDiscovery).toMatchObject({ truncated: true, maxFiles: 8 });

  save('src/package.json', '{"name":"dispatch"}');
  const projects = (hints: string[]) => resolveSemanticSourceWorld({ rootDir: root, projectRootHints: hints })
    .projects.map(p => [path.relative(root, p.rootDir).replaceAll('\\', '/'), p.projectKey]);
  expect(projects([])).toEqual([['alias', 'dispatch'], ['src', 'dispatch:2']]);
  // A hint still owns a fresh traversal, even when placed at a back edge.
  expect(projects(['src/back'])).toEqual([['alias', 'dispatch'], ['src', 'dispatch:2'], ['src/back', 'dispatch:3']]);
});

test.each(['ancestor', 'child'] as const)('same names and kinds cannot conceal a changed %s of a cycle', change => {
  const { root, file, save, link } = fixture();
  save('../first/app.ts');
  save('../second/app.ts');
  link('src', '../first');
  link('../first/back', '../first');
  link('../second/back', '../first');
  const original = resolveSemanticSourceWorld({ rootDir: root });
  expect(original.projects[0]!.sourceFiles.map(f => f.path)).toEqual(['src/app.ts']);
  expect(original.receipt.validate().isCurrent).toBe(true);

  // Move just one end. The other end still names the very same physical directory.
  const moved = change === 'ancestor' ? 'src' : '../first/back';
  fs.unlinkSync(file(moved));
  link(moved, '../second');
  expect(original.receipt.validate()).toMatchObject({ isCurrent: false, changedFacets: ['realpath'] });
  const current = original.resolveCurrent().sourceWorld;
  expect(current.sourceWorldRevision).toBe(resolveSemanticSourceWorld({ rootDir: root }).sourceWorldRevision);
  expect(current.projects[0]!.sourceFiles.map(f => f.path)).toEqual(['src/app.ts', 'src/back/app.ts']);
});

test('common layouts need no physical lookup unless repeated on the active path', () => {
  const { root, save } = fixture();
  for (let i = 0; i < 32; i++) save('src/feature-' + i + '/index.ts');
  const host = new NodeSemanticRuntimeProjectInputHost();
  const targets = vi.spyOn(host, 'realpath');
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(host);
  const first = resolveSemanticSourceWorld({ rootDir: root, projectInputAuthority });
  expect(first.receipt.validate().isCurrent).toBe(true);
  expect(targets).not.toHaveBeenCalled();

  // Identical non-empty listings up the path are not proof of recursion.
  save('pkg/pkg/pkg/pkg/component.ts');
  const nested = first.resolveCurrent().sourceWorld;
  expect(nested.projects[0]!.sourceFiles.map(f => f.path)).toContain('pkg/pkg/pkg/pkg/component.ts');
  expect(nested.projects[0]!.sourceDiscovery?.truncated).toBe(false);
  targets.mockClear();
  expect(nested.receipt.validate().isCurrent).toBe(true);
  expect(targets).toHaveBeenCalledTimes(3);
});

test('parallel links to a grandparent stop before multiplying either discovery walk', () => {
  const { root, save, link } = fixture();
  save('src/reports/list.ts');
  link('src/reports/left', 'src');
  link('src/reports/right', 'src');
  save('src/summary.ts');
  const host = new NodeSemanticRuntimeProjectInputHost();
  const read = host.readDirectory.bind(host);
  let visits = 0;
  vi.spyOn(host, 'readDirectory').mockImplementation(directory => {
    if (++visits > 12) throw new Error('Unbounded directory expansion');
    return read(directory);
  });
  const world = resolveSemanticSourceWorld({ rootDir: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host) });
  expect(world.projects[0]!.sourceFiles.map(f => f.path)).toEqual(['src/reports/list.ts', 'src/summary.ts']);
  expect(world.projects[0]!.sourceDiscovery?.truncated).toBe(true);
});

test('skipping a cycle preserves inspection but refuses complete coverage and edits until the link is removed', async () => {
  const { root, save, dispose } = routerReviewApp();
  const back = path.join(root, 'back');
  const filePath = path.join(root, 'app.html');
  const text = '<p>${caption}</p>\n' + links;
  const inspect = async () => {
    const runtime = await createSemanticRuntime({
      workspaceRoot: root, projects: [{ rootDir: root, projectKey: 'one', sourceDiscoveryOptions: { maxFiles: 50 } }],
    });
    try {
      const edit = await runtime.answerAppQuery({
        kind: 'template-rename', cursor: { filePath, line: 0, character: text.indexOf('caption') + 1 },
        newName: 'title', inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation', includeAuthoringTemplates: true,
      });
      const inventory = await runtime.answerAppQuery({ kind: 'resource-inventory', includeAuthoringTemplates: true });
      const migration = runtime.routerMigration({ projectKey: 'one', target: 'redesign-2595', inquiryProfile: 'mcp-orientation' });
      return { edit, inventory, migration };
    } finally { runtime.retireWorkspaceIncarnation(); }
  };
  try {
    save('app.ts', declarations.replace('class App {}', "class App { caption = 'Report'; }"));
    save('app.html', text);
    fs.symlinkSync(root, back, process.platform === 'win32' ? 'junction' : 'dir');
    const partial = await inspect();
    for (const result of [partial.edit, partial.inventory, partial.migration]) {
      expect(result.coverage).toBe('truncated');
      expect(result.summary).toContain('directory cycle');
      expect(result.summary).not.toContain('maxFiles');
    }
    expect(partial.edit.value).toMatchObject({ status: 'not-available', reason: 'incomplete-template-coverage', edits: [] });
    expect(partial.migration.value.totals.rows).toBeGreaterThan(0);
    fs.unlinkSync(back);
    const full = await inspect();
    expect(full.edit.value).toMatchObject({ status: 'available' });
    expect(full.inventory.coverage).not.toBe('truncated');
    expect(full.migration.coverage).toBe('complete');
    expect(full.migration.value.totals).toEqual(partial.migration.value.totals);
  } finally { dispose(); }
}, 60_000);
