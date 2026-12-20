import { spawnSync } from 'node:child_process';
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { inputFiles, visitContractInputs } from '../scripts/input-files.mjs';
import { fixtureChildRoots } from '../scripts/pressure-root-selection.mjs';

// A deduplicated file can look like a reparse point in a directory listing.
// Model that report even on volumes where the two APIs normally agree.
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readdirSync(dir: string, options?: { withFileTypes?: boolean }) {
      if (!options?.withFileTypes) return fs.readdirSync(dir);
      return fs.readdirSync(dir, { withFileTypes: true }).map(entry =>
        entry.name === 'optimized.ts'
          ? { name: entry.name, isFile: (): boolean => false, isDirectory: (): boolean => false, isSymbolicLink: (): boolean => true }
          : entry);
    },
  };
});

test('a regular source survives an ambiguous directory listing; a directory link never contributes', () => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'contract sources '));
  const child = path.join(root, 'fixture');
  const other = path.join(root, 'empty');
  const link = path.join(root, 'alias');
  try {
    mkdirSync(child);
    mkdirSync(other);
    const file = path.join(child, 'optimized.ts');
    writeFileSync(file, 'export const value = 42;');
    symlinkSync(child, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(fixtureChildRoots(root)).toEqual([child]);
    expect([...inputFiles(link)]).toEqual([]);
    const twin = path.join(child, 'other.ts');
    linkSync(file, twin);
    writeFileSync(path.join(child, 'note.md'), 'not code');
    const visited: string[] = [];
    expect(visitContractInputs([root], ['.ts'], (f: string) => visited.push(f))).toMatchObject({ inputCount: 2 });
    expect(visited).toEqual([file, twin]);
    expect(() => visitContractInputs([child, other], ['.ts'], () => {})).toThrow('No eligible contract inputs');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  ['checker-value-access', 'nested/extra.ts', 'checker.getSymbolAtLocation(node);', 'getSymbolAtLocation'],
  ['inquiry-continuations', 'nested/extra.ts', 'new InquiryContinuation(a, b, c);', 'without applicability'],
  ['expression-context-usage', 'nested/extra.ts', 'new CheckerExpressionTypeEvaluationContext();', 'creation must stay'],
  ['expression-context-usage', 'api/incomplete-expression-reads.ts',
    'function unrelatedRead() { return CheckerExpressionTypeEvaluationContext.knownScope(root, scope); }',
    'unrelatedRead', 'function incompleteExpressionReads() { return CheckerExpressionTypeEvaluationContext.knownScope(root, scope); }'],
])('%s rejects a policy violation in %s even with a healthy peer', (name, file, violation, message, replacement?: string) => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'contract challenge '));
  const runner = `contract-${name}.mjs`;
  const pkg = path.join(root, 'packages', 'semantic-runtime');
  const scripts = path.join(pkg, 'scripts');
  const bad = path.join(pkg, 'src', file);
  const good = path.join(pkg, 'src', 'unchanged.ts');
  try {
    for (const dir of [scripts, path.dirname(bad), path.join(root, 'node_modules')]) mkdirSync(dir, { recursive: true });
    const ts = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
    symlinkSync(ts, path.join(root, 'node_modules/typescript'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const script of [runner, 'input-files.mjs']) {
      copyFileSync(path.resolve(import.meta.dirname, '../scripts', script), path.join(scripts, script));
    }
    const check = () => spawnSync(process.execPath, [path.join(scripts, runner), '--report-inputs'], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000,
    });
    writeFileSync(good, 'export type Id = string;');
    writeFileSync(bad, violation);
    const failed = check();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(message);
    expect(failed.stderr).toContain(`${path.basename(bad)}:1:`);
    writeFileSync(bad, replacement ?? 'export const value = 2;');
    const result = check();
    expect(result.status, result.stderr).toBe(0);
    const expected = name === 'expression-context-usage'
      ? [good, bad, path.join(scripts, runner), path.join(scripts, 'input-files.mjs')]
      : [good, bad];
    expect(JSON.parse(result.stdout).inputs.sort()).toEqual(expected.sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
