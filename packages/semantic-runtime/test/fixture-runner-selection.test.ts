import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { selectFixturePaths } from '../scripts/fixture-selection.mjs';

const scripts = path.resolve(import.meta.dirname, '../scripts');
const smoke = 'smoke-fixture-runtime';
const typecheck = 'typecheck-fixtures';
const verify = 'verify-fixture-manifests';
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'fixture selectors '));
  mkdirSync(path.join(root, 'empty'));
  mkdirSync(path.join(root, 'apps', 'one', 'src'), { recursive: true });
  const dir = path.join(root, 'apps', 'one');
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { check: 'unused', build: 'unused' } }));
  writeFileSync(path.join(dir, 'index.html'), '<body>fixture</body>');
  writeFileSync(path.join(dir, 'semantic-fixture.json'), '{"expectedEffects":[]}');
  writeFileSync(path.join(dir, 'src', 'main.ts'), 'export const n: number = 1;');
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

function run(script: string, args: string[], status: number, shard: NodeJS.ProcessEnv = {}) {
  // All smoke checks use empty or invalid shards. Keep package managers off PATH even on regression.
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(?:path|(?:fixture_runtime|smoke)_(?:start|limit|keep_temp))$/i.test(name)));
  const child = spawnSync(process.execPath, [path.join(scripts, script + '.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env, PATH: '', TMP: root, TEMP: root, TMPDIR: root, ...shard },
    windowsHide: true,
    timeout: 30_000,
  });
  if (child.error) throw child.error;
  expect(child.status, child.stdout + child.stderr).toBe(status);
  return JSON.parse(status === 0 ? child.stdout : child.stderr);
}

test('default collections must each contribute fixtures, just like requested roots', async () => {
  const apps = path.join(root, 'apps');
  const empty = path.join(root, 'empty');
  const { errors } = await selectFixturePaths({
    args: [],
    manifestName: 'semantic-fixture.json',
    defaults: [{ root: apps }, { root: empty }],
    collect: (directory: string, paths: string[]) => {
      if (directory === apps) paths.push(path.join(apps, 'one'));
    },
  });
  expect(errors).toEqual([{ root: empty, reason: 'no-eligible-fixtures' }]);
});

test.each([smoke, typecheck, verify])('%s rejects an empty selection and names every unmatched input', (script) => {
  const missing = path.join(root, 'missing project');
  expect(run(script, [missing], 1)).toMatchObject({
    ok: false, fixtureCount: 0, selectionErrors: [{ root: missing, reason: 'missing' }],
  });
  const args = ['apps', 'empty', missing, ''];
  if (script === verify) args.unshift('--write');
  expect(run(script, args, 1, { FIXTURE_RUNTIME_LIMIT: '0' })).toMatchObject({
    ok: false, fixtureCount: 0, fixtures: [],
    selectionErrors: [
      { root: 'empty', reason: 'no-eligible-fixtures' },
      { root: missing, reason: 'missing' },
      { root: '', reason: 'empty-path' },
    ],
  });
  expect(existsSync(path.join(root, 'apps', 'one', 'semantic-verification.json'))).toBe(false);
});

test('manifest file selectors require an existing semantic-fixture.json before verification', () => {
  const missing = path.join(root, 'no-such', 'semantic-fixture.json');
  expect(run(verify, ['apps/one/semantic-fixture.json', missing, 'apps/one/package.json'], 1))
    .toMatchObject({
      ok: false, fixtureCount: 0,
      selectionErrors: [{ root: missing, reason: 'missing' }, { root: 'apps/one/package.json', reason: 'unsupported-file' }],
    });
});

test('manifest inventory names the same real files for leaf, directory and overlapping collection inputs', () => {
  const second = path.join(root, 'apps/two');
  mkdirSync(second);
  const manifest = 'semantic-fixture.json';
  writeFileSync(path.join(second, manifest), '{}');
  const link = path.join(root, 'apps/alias');
  symlinkSync(second, link, process.platform === 'win32' ? 'junction' : 'dir');
  const list = (...args: string[]) => run(verify, ['--list-inputs', ...args], 0);
  const first = path.join(root, 'apps/one', manifest);
  const last = path.join(second, manifest);
  expect(list('apps')).toEqual({ mode: 'selection', inputCount: 2, inputs: [first, last] });
  expect(list(first, second)).toEqual(list('apps/one', last, 'apps'));
  expect(run(verify, ['--list-inputs', first, link], 1).selectionErrors).toEqual([{ root: link, reason: 'link' }]);
  // This real regular file disappeared on volumes using transparent deduplication.
  const project = 'fixtures/app-builder/application-assembly-projects-and-milestones';
  expect(list(project)).toEqual(list(project + '/' + manifest));
});

test('package-relative generated manifest and workspace-relative typecheck inputs still run', () => {
  const seed = 'fixtures/app-builder/di-state-task-state';
  expect(run(verify, [seed + '/semantic-fixture.json'], 0)).toMatchObject({
    ok: true, fixtureCount: 1, fixtures: [{ fixture: 'packages/semantic-runtime/' + seed, ok: true,
      checks: ['reopen', 'source-quality', 'idempotency'] }],
  });
  expect(run(typecheck, ['packages/semantic-runtime/' + seed], 0)).toMatchObject({
    ok: true, fixtureCount: 1, fixtures: [{ sourceOnly: true, ok: true }],
  });
});

test('recursive typecheck respects implicit includes, explicit files and paths, and rejects inputless solutions', () => {
  const sibling = path.join(root, 'apps', 'two');
  mkdirSync(path.join(sibling, 'src'), { recursive: true });
  writeFileSync(path.join(sibling, 'tsconfig.json'), '{}');
  writeFileSync(path.join(sibling, 'package.json'), '{}');
  writeFileSync(path.join(sibling, 'src', 'main.ts'), 'export const n: number = "broken";');
  const mapped = path.join(root, 'apps', 'z-mapped');
  mkdirSync(mapped);
  writeFileSync(path.join(mapped, 'package.json'), '{}');
  writeFileSync(path.join(mapped, 'tsconfig.json'), JSON.stringify({
    files: ['main.ts'], compilerOptions: { paths: { 'own-label': ['./label.ts'] } },
  }));
  writeFileSync(path.join(mapped, 'main.ts'), 'import { label } from "own-label"; export const name: string = label;');
  writeFileSync(path.join(mapped, 'label.ts'), 'export const label = "ok";');
  writeFileSync(path.join(mapped, 'ignored.ts'), 'export const n: number = "broken";');
  const solution = path.join(root, 'apps', 'z-solution');
  mkdirSync(solution);
  writeFileSync(path.join(solution, 'package.json'), '{}');
  writeFileSync(path.join(solution, 'tsconfig.json'), '{"files":[],"references":[{"path":"../z-mapped"}]}');

  expect(run(typecheck, ['--', path.join(root, 'apps'), 'apps/one'], 1)).toMatchObject({
    ok: false, fixtureCount: 4, fixtures: [
      { sourceOnly: true, ok: true },
      { ok: false, diagnostics: [expect.stringMatching(/two\/src\/main.ts.*TS2322/)] },
      { ok: true },
      { ok: false, diagnostics: [expect.stringContaining('No TypeScript inputs')] },
    ],
  });
});

test('smoke distinguishes a deliberate empty shard from missing roots and malformed bounds', () => {
  for (const shard of [{ FIXTURE_RUNTIME_LIMIT: '0' }, { SMOKE_START: '1' }]) {
    expect(run(smoke, ['apps'], 0, shard)).toMatchObject({
      ok: true, eligibleFixtureCount: 1, fixtureCount: 0, emptyShard: true,
    });
  }
  for (const value of ['not-a-number', '-1', '0.5', '', '9007199254740992']) {
    expect(run(smoke, ['apps'], 1, { FIXTURE_RUNTIME_START: value, SMOKE_LIMIT: '0' })).toMatchObject({
      ok: false, fixtureCount: 0, selectionErrors: [{ option: 'FIXTURE_RUNTIME_START' }],
    });
  }
  expect(run(smoke, ['apps'], 1, { SMOKE_LIMIT: 'bad' })).toMatchObject({
    ok: false, fixtureCount: 0, selectionErrors: [{ option: 'SMOKE_LIMIT' }],
  });
});
