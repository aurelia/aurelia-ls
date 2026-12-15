import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const suite = fileURLToPath(new URL('../scripts/contract-suite.mjs', import.meta.url));

function run(file: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 10_000 });
  if (result.error) throw result.error;
  return result;
}

function listedScripts(...args: string[]) {
  const result = run(suite, '--list', ...args);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trimEnd().split(/\r?\n/).slice(1).map(line => line.split('\t')[3]);
}

describe('semantic contract selection', () => {
  test('lists dotted prefixes and aliases once, intersecting only after combining each axis', () => {
    const builtIns = 'contract-template-controller-built-ins.mjs';
    expect(listedScripts()).toContain(builtIns);
    expect(listedScripts('--route', 'type-system', '--domain', 'controller')).toEqual([builtIns]);
    expect(listedScripts('--route=app-pattern, type-system.template-controller-built-ins', '--route', 'template',
      '--domain', 'component;overlay', '--tier=fast')).toEqual([
      builtIns,
      'contract-component-object-boundary.mjs',
    ]);
    // Both routes exist, but the selected domain excludes di.
    expect(listedScripts('--route', 'evaluation', '--route', 'di', '--domain=ambient-declarations')).toEqual([
      'contract-evaluation-ambient-declarations.mjs',
    ]);
  });

  test.each([
    { args: ['--route', 'dii'], error: 'dii' },
    { args: ['--route=di,dii'], error: 'dii' },
    { args: ['--domain', 'api;open-seem'], error: 'open-seem' },
    { args: ['--tier', 'fast', '--tier', 'fasst'], error: 'fasst' },
    { args: ['--tier='], error: '--tier' },
    { args: ['--domain', '   '], error: '--domain' },
    { args: ['--route', 'di;;template'], error: '--route' },
    { args: ['--route', '--skip-build'], error: '--route' },
    { args: ['--route', 'di', '--domain', 'forms'], error: 'No contract scripts matched' },
  ])('does not list a partial or empty selection for $args', ({ args, error }) => {
    const result = run(suite, '--list', ...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(error);
  });

  test('rejects a mixed selection before starting even the valid child', () => {
    // Execute the CLI against an inert witness instead of building or running a real contract.
    const root = mkdtempSync(path.join(tmpdir(), 'semantic-contracts-'));
    try {
      const scripts = path.join(root, 'scripts');
      mkdirSync(scripts);
      const runner = path.join(scripts, 'contract-suite.mjs');
      copyFileSync(suite, runner);
      const child = 'contract-di-registration-open-reasons.mjs';
      writeFileSync(path.join(scripts, child), "import { appendFileSync } from 'node:fs'; appendFileSync('calls', 'di');");
      const calls = path.join(root, 'calls');
      const mixed = run(runner, '--skip-build', '--route', 'di', '--route', 'dii');
      expect(mixed.status).toBe(1);
      expect(mixed.stderr).toContain('dii');
      expect(existsSync(calls)).toBe(false);

      const valid = run(runner, '--skip-build', '--route', 'di,di', '--domain', 'registration');
      expect(valid.status, valid.stderr).toBe(0);
      expect(valid.stdout).toContain(child);
      expect(readFileSync(calls, 'utf8')).toBe('di');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
