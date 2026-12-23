import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  ManagedSemanticWorkspaceOperationStaleError,
  ManagedSemanticWorkspaceSession,
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  type SemanticProjectSelection,
} from '../src/index.js';

const plain = 'export const value = 1;';
const app = 'import { Aurelia } from "aurelia"; new Aurelia().app(App);';

function workspace() {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'project-choice-'));
  const keys = ['plain', 'library', 'first', 'second'];
  const projects = keys.map(projectKey => {
    const rootDir = path.join(workspaceRoot, projectKey);
    mkdirSync(rootDir);
    writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({
      name: projectKey, dependencies: projectKey === 'library' ? { aurelia: '*' } : {},
    }));
    writeFileSync(path.join(rootDir, 'index.ts'), projectKey === 'first' || projectKey === 'second' ? app : plain);
    writeFileSync(path.join(rootDir, 'view.html'), '<template></template>');
    return { projectKey, rootDir };
  });
  const reads = new Set<string>();
  const host = new NodeSemanticRuntimeProjectInputHost({
    fileExists: () => undefined,
    readFile(file) {
      if (path.basename(file) === 'index.ts') reads.add(path.basename(path.dirname(file)));
      return undefined;
    },
  });
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot, projects, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  const select = (selection: SemanticProjectSelection) =>
    session.run(({ runtime }) => runtime.projectCandidates(selection, 'lsp-cursor').value);
  return {
    session, reads, select,
    removeDependency: () => writeFileSync(path.join(workspaceRoot, 'library', 'package.json'), '{"name":"library"}'),
    replace: (key: string, text: string) => writeFileSync(path.join(workspaceRoot, key, 'index.ts'), text),
    async close() {
      await session.dispose();
      rmSync(workspaceRoot, { recursive: true, force: true });
    },
  };
}

test('retention stops at the first positive shape, default keeps preceding negatives, exact keys keep workspace order', async () => {
  const { session, reads, select, replace, removeDependency, close } = workspace();
  try {
    expect(await select('first-aurelia')).toMatchObject([{ projectKey: 'library', analysisKind: 'resource-library-authoring' }]);
    expect(reads).toEqual(new Set(['plain', 'library']));
    reads.clear();
    const [first] = await select('default-app');
    expect(first?.projectKey).toBe('first');
    expect(reads).toEqual(new Set(['plain', 'library', 'first']));
    reads.clear();
    const keys = { projectKeys: ['second', 'missing', 'library', 'second'] };
    const exact = await select(keys);
    expect(exact.map(row => row.projectKey)).toEqual(['library', 'second']);
    expect(reads).toEqual(new Set(['library', 'second']));
    expect(await select({ projectKeys: [] })).toEqual([]);
    const summary = await session.run(({ runtime }) => runtime.summary().value);
    expect(summary.defaultAppProjectKey).toBe(first?.projectKey);
    expect(summary.appCandidates).toEqual([first, exact[1]]);

    // Reclassify from current bytes even when no file event was delivered.
    replace('plain', app);
    expect((await select('default-app'))[0]?.projectKey).toBe('plain');
    expect((await select('first-aurelia'))[0]?.projectKey).toBe('plain');
    replace('plain', plain);
    replace('first', plain);
    expect((await select('default-app'))[0]?.projectKey).toBe('second');
    replace('second', plain);
    expect(await select('default-app')).toEqual([]);
    removeDependency();
    reads.clear();
    expect(await select('first-aurelia')).toEqual([]);
    expect(reads).toEqual(new Set(['plain', 'library', 'first', 'second']));
    replace('second', app);
    expect((await select('first-aurelia'))[0]?.projectKey).toBe('second');
  } finally { await close(); }
});

test('selection egress rejects a changed preceding non-match but does not depend on unrelated later shapes', async () => {
  const { session, select, replace, close } = workspace();
  try {
    await select('default-app');
    await expect(session.run(({ runtime }) => {
      const current = runtime.projectCandidates('default-app', 'lsp-cursor').value;
      replace('second', plain);
      return current[0]?.projectKey;
    })).resolves.toBe('first');
    await expect(session.run(({ runtime }) => {
      runtime.projectCandidates('default-app', 'lsp-cursor');
      replace('plain', app);
    })).rejects.toBeInstanceOf(ManagedSemanticWorkspaceOperationStaleError);
    expect((await select('default-app'))[0]?.projectKey).toBe('plain');
  } finally { await close(); }
});
