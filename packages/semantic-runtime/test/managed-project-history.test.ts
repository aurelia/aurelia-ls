import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationContext } from '../src/api/managed-workspace-session.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { deferred } from './support/deferred.js';

// Base configurations live outside the discovered roots. No watcher or
// structural invalidation tells the session which imports changed.
function board() {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'project-history-')));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'dispatch');
  const config = (name: string) => path.join(parent, name + '.json');
  for (const name of ['stable', 'old', 'new']) {
    writeFileSync(config(name), JSON.stringify({ compilerOptions: { strict: true } }));
  }
  function project(folder: string, name: string, extend: string) {
    const dir = path.join(root, folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name }));
    writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ extends: '../../' + extend + '.json' }));
    writeFileSync(path.join(dir, 'driver.ts'), 'export const name = "Alex";');
  }
  project('counter', 'counter', 'stable');
  project('night', 'shift', 'old');
  return { root, config, project };
}

function projects({ runtime }: ManagedSemanticWorkspaceOperationContext) {
  return runtime.summary({ projectPage: { size: 20 } }).value.projects.map(p => [p.projectKey, path.basename(p.rootDir)]);
}

test('the last selected dependency survives a project rekey, earlier inputs and their generations do not', async () => {
  const { root, config, project } = board();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  // Keep a witness to the superseded input, not a count of filesystem calls.
  const captures = vi.spyOn(SemanticRuntimeProjectInputAuthority.prototype, 'capture');
  try {
    expect(await session.run(projects)).toEqual([['counter', 'counter'], ['shift', 'night']]);
    const old = captures.mock.results.find(row => row.type === 'return' && row.value.projectKey === 'shift')?.value;
    expect(old?.isCurrent()).toBe(true);
    expect(session.mayDependOnFileContent(config('old'))).toBe(true);
    project('night', 'relief', 'new');
    expect(await session.run(projects)).toEqual([['counter', 'counter'], ['relief', 'night']]);
    expect(session.mayDependOnFileContent(config('stable'))).toBe(true);
    expect(session.mayDependOnFileContent(config('new'))).toBe(true);
    expect(session.mayDependOnFileContent(config('old'))).toBe(false);
    expect(old?.isCurrent()).toBe(false);
    project('night', 'shift', 'old');
    await session.run(projects);
    expect(session.mayDependOnFileContent(config('old'))).toBe(true);
    expect(session.mayDependOnFileContent(config('new'))).toBe(false);
    expect(old?.isCurrent()).toBe(false);
  } finally { captures.mockRestore(); await session.dispose(); }
});

test('each managed workspace observes only its own active inputs without retiring a shared authority', async () => {
  const { root, config, project } = board();
  const authority = new SemanticRuntimeProjectInputAuthority();
  const release = new ManagedSemanticWorkspaceSession({ workspaceRoot: root, projectInputAuthority: authority });
  const neighbor = board();
  const other = new ManagedSemanticWorkspaceSession({ workspaceRoot: path.join(neighbor.root, 'night'), projects: [
    { rootDir: path.join(neighbor.root, 'night'), projectKey: 'sibling' },
  ], projectInputAuthority: authority });
  try {
    const live = await other.runWithReceipt(projects);
    try {
      expect(live.value).toEqual([['sibling', 'night']]);
      await release.run(projects);
      project('night', 'relief', 'new');
      await release.run(projects);
      expect(authority.hasCapturedFileContent(neighbor.config('old'))).toBe(true);
      expect(release.mayDependOnFileContent(neighbor.config('old'))).toBe(false);
      expect(release.mayDependOnFileContent(config('old'))).toBe(false);
      expect(release.mayDependOnFileContent(config('new'))).toBe(true);
      expect(other.mayDependOnFileContent(config('new'))).toBe(false);
      await release.dispose();
      expect(await other.run(ctx => ctx.tryAbsorbReceipt(live.receipt))).toBe(true);
      expect(other.mayDependOnFileContent(neighbor.config('old'))).toBe(true);
    } finally { live.receipt.dispose(); }
  } finally { await Promise.all([release.dispose(), other.dispose()]); }
});

test('one host routes dependencies to both workspaces even when their project names collide', async () => {
  const host = new SemanticRuntimeProjectInputAuthority();
  const north = board(), south = board();
  const a = new ManagedSemanticWorkspaceSession({ workspaceRoot: north.root, projectInputAuthority: host });
  const b = new ManagedSemanticWorkspaceSession({ workspaceRoot: south.root, projectInputAuthority: host });
  const raw = host.capture({ projectKey: 'shift', rootDir: path.dirname(south.root) });
  const rawFile = south.config('new');
  raw.host.readFile(rawFile);
  const interest = (session: ManagedSemanticWorkspaceSession) =>
    [north.config('old'), south.config('old'), rawFile].map(file => session.mayDependOnFileContent(file));
  try {
    const expected = [['counter', 'counter'], ['shift', 'night']];
    expect(await a.run(projects)).toEqual(expected);
    expect(await b.run(projects)).toEqual(expected);
    expect(interest(a)).toEqual([true, false, false]);
    expect(interest(b)).toEqual([false, true, false]);
    expect(raw.isCurrent()).toBe(true);

    host.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, north.config('old'))]);
    expect(await a.run(projects)).toEqual(expected);
    expect(interest(b)).toEqual([false, true, false]);
    expect(raw.isCurrent()).toBe(true);
    await b.dispose();
    expect(host.hasCapturedFileContent(south.config('old'))).toBe(false);
    expect(host.hasCapturedFileContent(north.config('old'))).toBe(true);
    expect(interest(a)).toEqual([true, false, false]);
    await a.dispose();
    expect(host.hasCapturedFileContent(north.config('old'))).toBe(false);
    expect(raw.isCurrent()).toBe(true);
    expect(host.hasCapturedFileContent(rawFile)).toBe(true);
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

test.each(['shift', 'relief'])('after a broad event only the plan selected for %s keeps its exact dependencies', async name => {
  const { root, config, project } = board();
  const host = new SemanticRuntimeProjectInputAuthority();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root, projectInputAuthority: host });
  const checkPlan = async (active: string, retired: string) => {
    host.advance();
    expect(host.hasCapturedFileContent(config(active))).toBe(false);
    // Validate the admission but don't ask for an answer that would repopulate the generation tables.
    await session.run(({ hasProject }) => expect(hasProject('counter')).toBe(true));
    expect(host.hasCapturedFileContent(config(active))).toBe(false);
    expect(session.mayDependOnFileContent(config(active))).toBe(true);
    expect(session.mayDependOnFileContent(config(retired))).toBe(false);
    expect(session.mayDependOnFileContent(config('stable'))).toBe(true);
  };
  try {
    await session.run(projects);
    await checkPlan('old', 'new');
    // Identical options under another base allow an equivalent handoff; a renamed project forces replacement.
    project('night', name, 'new');
    expect(await session.run(projects)).toEqual([['counter', 'counter'], [name, 'night']]);
    await checkPlan('new', 'old');
  } finally { await session.dispose(); }
});

test('an in-flight project claim cannot move to another root under the same name', async () => {
  const { root, project } = board();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const ready = deferred<void>(), drain = deferred<void>();
  try {
    const held = await session.runWithReceipt(projects);
    try {
      const reading = session.run(async ctx => {
        const admitted = projects(ctx);
        ready.resolve();
        await drain.promise;
        return admitted;
      });
      await ready.promise;
      project('night', 'relief', 'new');
      project('day', 'shift', 'new');
      const queued = session.run(ctx => ({
        admitted: projects(ctx),
        reused: ctx.tryAbsorbReceipt(held.receipt),
      }));
      drain.resolve();
      await expect(reading).rejects.toMatchObject({ reason: 'source-world-changed' });
      await expect(queued).resolves.toEqual({
        admitted: [['counter', 'counter'], ['shift', 'day'], ['relief', 'night']], reused: false,
      });
    } finally { held.receipt.dispose(); }
  } finally { drain.resolve(); await session.dispose(); }
});
