import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { SemanticAppQueryKind as Kind } from '../out/api/contracts.js';
import { semanticAppQueryCatalogRow, unsupportedSemanticAppQuerySelectorFields } from '../out/api/app-query-catalog.js';
import { parseAppPressure, pressureQueries, requirePressureCursor } from '../scripts/pressure-queries.mjs';
import { parsePressureRootCliOptions, pressureRootsForOptions } from '../scripts/pressure-root-selection.mjs';

const cursor = { filePath: 'src/app.html', line: 1, character: 10 };

test('every positive pressure shape passes the product selector check, with its own locus and page mode', () => {
  const defaults = pressureQueries({});
  expect(defaults).toHaveLength(21);
  const plans = pressureQueries({
    kinds: Object.values(Kind), cursor, size: 31, resourceKey: 'control', newName: 'title',
  });
  expect(plans.map(({ query }) => query.kind)).toEqual(Object.values(Kind));
  for (const { query } of plans) {
    const row = semanticAppQueryCatalogRow(query.kind);
    expect(unsupportedSemanticAppQuerySelectorFields(query), query.kind).toEqual([]);
    expect(query.cursor).toEqual(row.requiresCursor ? cursor : undefined);
    const paged = row.pagingKind === 'offset-cursor' || row.pagingKind === 'continuation-cursor';
    expect(query.page, query.kind).toEqual(paged ? { size: 31 } : undefined);
    expect(query.rowPageSize).toBe(query.kind === Kind.RouterOverview ? 20 : undefined);
  }
  expect(pressureQueries({ kinds: [Kind.TemplateDocumentOwnership] })[0]?.query)
    .toEqual({ kind: Kind.TemplateDocumentOwnership });
});

test('reject incomplete or unused selectors before opening an app', () => {
  const plan = (...args: string[]) => pressureQueries(parseAppPressure(args, {}));
  expect(() => plan('--query', 'summary;template-rename')).toThrow('--cursor');
  expect(() => plan('--query', 'resource-availability-explanation', '--cursor', 'app.html:1:0')).toThrow('--resource-key');
  expect(() => plan('--query', 'summary', '--cursor', 'app.html:1:0')).toThrow('No selected query');
  expect(() => plan('--query', 'summary', '--expect-unsupported', 'summary')).toThrow('Conflicting');
  expect(() => plan('--query', 'summary, ,')).toThrow('Empty selection');
  expect(() => plan('--queries', ';,')).toThrow('Empty selection');
  expect(() => plan('--rows', '')).toThrow('Missing value');
  expect(() => plan('--query', 'template-references', '--cursor', 'index.html:1:-1')).toThrow('zero-based');
  expect(() => parseAppPressure([], { SEMANTIC_RUNTIME_PRESSURE_QUERY_PAGE_SIZE: '1x' })).toThrow('page size');
});

test('empty root and fixture selectors cannot expand into defaults or silently disappear beside a real file', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressure selection '));
  const child = path.join(root, 'case');
  const env = 'TEST_PRESSURE_COLLECTIONS';
  try {
    mkdirSync(child);
    mkdirSync(path.join(root, 'empty'));
    writeFileSync(path.join(child, 'sample.html'), '<p>hello</p>');
    const config = { workspaceRoot: root, pressureFixtureRoot: root, defaultRoots: [child], envRootNames: [env], label: 'test' };
    const plan = (...args: string[]) => pressureRootsForOptions(parsePressureRootCliOptions(args, config), config);
    expect(plan('--fixture', 'case', '--root', root)).toEqual([child]);
    expect(() => plan('--fixture', ' ,; ')).toThrow('Empty selection');
    expect(() => plan('--fixture', 'case', '--fixture=pressure:')).toThrow('fixture name');
    expect(() => plan('--root', 'case', '--root', 'empty')).toThrow('empty');
    expect(() => plan('--root', 'case', '--root', 'missing')).toThrow('Missing');
    expect(() => plan('--fixture', '../case')).toThrow('fixture name');
    expect(() => requirePressureCursor([child], cursor)).toThrow('Cannot read');
    expect(() => requirePressureCursor([child], { ...cursor, filePath: 'sample.html' })).toThrow('outside');
    process.env[env] = path.delimiter;
    expect(() => plan()).toThrow('Empty selection');
    expect(plan('--fixture=case')).toEqual([child]);
  } finally {
    delete process.env[env];
    rmSync(root, { recursive: true, force: true });
  }
});

function run(args: string[], status: number) {
  const entry = path.resolve(import.meta.dirname, '../scripts/app-api-pressure.mjs');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SEMANTIC_RUNTIME_')));
  const result = spawnSync(process.execPath, [entry, '--fixture', 'app-pattern-minimal-app', ...args], {
    windowsHide: true, encoding: 'utf8', env, timeout: 60_000,
  });
  expect(result.status, result.error?.message ?? result.stderr).toBe(status);
  expect(result.stdout).not.toContain('src/app.html');
  return JSON.parse(result.stdout);
}

test('the real CLI answers nondefault questions, preserves a zero row budget and accounts for a negative control', () => {
  const result = run([
    '--query', 'TemplateRename;template-references;runtime-expression-access-uses;summary',
    '--cursor', 'src/app.html:1:10', '--new-name', 'description', '--rows', '0',
    '--expect-unsupported', 'resource-availability-explanation',
  ], 0);
  expect(result).toMatchObject({
    ok: true, openedApps: 1, attempted: 5, answered: 4, expectedUnsupported: 1, failures: 0,
    counts: { 'template-rename:edits': 2, 'template-references:rows': 0, 'template-references:continuation:next-page': 1 },
  });
  expect(result.completed[0].queries[0]).toMatchObject({ kind: 'template-rename', selection: 'exact', coverage: 'complete' });
  expect(result.completed[0].queries.map((q: {kind: string}) => q.kind))
    .toEqual(result.requested.map((q: {kind: string}) => q.kind));
}, 65_000);

test('a successful neighboring query does not mask a contradicted negative expectation', () => {
  const result = run(['--query', 'summary', '--expect-unsupported', 'runtime-expression-access-uses'], 1);
  expect(result).toMatchObject({ ok: false, attempted: 2, answered: 2, failures: 1 });
  expect(result.completed[0].queries[1]).toMatchObject({ result: 'answered', matched: false });
}, 65_000);
