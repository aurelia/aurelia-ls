import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSemanticRuntime,
  SEMANTIC_APP_ANALYSIS_DEPTHS,
  SemanticProjectShapeKind,
} from '../out/index.js';
import {
  fixtureChildRoots,
  parsePressureRootCliOptions,
  pressureRootsForOptions,
  splitCliList,
} from './pressure-root-selection.mjs';
import { parseAppPressure, pressureQueries, requirePressureCursor } from './pressure-queries.mjs';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const workspaceRoot = path.resolve(packageRoot, '../..');
const pressureFixtureRoot = path.join(workspaceRoot, 'packages/semantic-runtime/fixtures/pressure');
const pressureRootSelectionConfig = {
  workspaceRoot,
  pressureFixtureRoot,
  fixtureCollections: [{ prefix: 'app-builder', rootDir: path.join(packageRoot, 'fixtures/app-builder') }],
  get defaultRoots() { return fixtureChildRoots(pressureFixtureRoot); },
  envRootNames: ['SEMANTIC_RUNTIME_PRESSURE_ROOTS'],
  usageName: 'pnpm --filter @aurelia-ls/semantic-runtime pressure:app-api',
  label: 'app-api pressure',
  fixtureHelp: 'Use --fixture <name> or app-builder:<name>. Select --query <kinds> [--rows N] [--cursor file:line:character] [--new-name name] [--resource-key key]. --expect-unsupported <kinds> selects a negative control. --plan lists the workload without opening projects.',
};
const appApiCli = parseAppPressure(process.argv.slice(2));
const cliOptions = parsePressureRootCliOptions(appApiCli.rootArgs, pressureRootSelectionConfig);
const queries = pressureQueries(appApiCli);
const roots = pressureRootsForOptions(cliOptions, pressureRootSelectionConfig);
requirePressureCursor(roots, appApiCli.cursor);
const analysisDepth = process.env.SEMANTIC_RUNTIME_PRESSURE_ANALYSIS_DEPTH ?? 'binding-observation';
if (!SEMANTIC_APP_ANALYSIS_DEPTHS.includes(analysisDepth)) throw new Error('Unsupported pressure analysis depth.');
const projectShapeFilter = pressureProjectShapeFilter();
const inputs = roots.map((root, index) => ({ input: index + 1, label: fixtureRootLabel(root) }));
const plan = {
  analysisDepth,
  projectShapes: projectShapeFilter ? [...projectShapeFilter] : 'all',
  queryPageSize: appApiCli.size,
  requested: queries.map(({ query, expected, problems }) => ({
    kind: query.kind, expected, fields: Object.keys(query), unsupportedFields: problems,
  })),
};

if (appApiCli.plan) {
  console.log(JSON.stringify({ mode: 'plan', ...plan, inputs }, null, 2));
} else {
  const started = performance.now();
  const results = [];
  for (const root of roots) results.push(await readPressureForRoot(root));
  const aggregate = combineResults(results);
  const completed = results.map((result, index) => ({
    ...inputs[index], status: result.status, queries: result.attempts,
  }));
  const attempts = results.flatMap(result => result.attempts);
  const ok = aggregate.openedApps > 0 && aggregate.failures === 0
    && attempts.length === aggregate.openedApps * queries.length;
  console.log(JSON.stringify({
    ok, ...plan, completed,
    attempted: attempts.length,
    answered: attempts.filter(a => a.result === 'answered').length,
    expectedUnsupported: attempts.filter(a => a.result === 'unsupported' && a.matched).length,
    elapsedMilliseconds: Math.round(performance.now() - started),
    ...aggregate,
    results: Object.fromEntries(aggregate.results),
    selections: Object.fromEntries(aggregate.selections),
    coverages: Object.fromEntries(aggregate.coverages),
    counts: Object.fromEntries(aggregate.counts),
    diagnostics: Object.fromEntries(aggregate.diagnostics),
  }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function readPressureForRoot(root) {
  const label = fixtureRootLabel(root);
  const storeKey = `app-api-pressure:${safeStoreKey(label)}`;
  const result = {
    status: 'failed',
    attempts: [],
    openedApps: 0,
    skippedProjects: 0,
    failures: 0,
    results: new Map(),
    selections: new Map(),
    coverages: new Map(),
    counts: new Map(),
    diagnostics: new Map(),
  };
  let runtime;
  try {
    runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey,
    });
    const app = await runtime.openApp({ analysisDepth });
    if (!projectShapeAllowed(app.summary().value.projectShapeKind)) {
      result.status = 'skipped:project-shape';
      result.skippedProjects += 1;
      return result;
    }
    result.openedApps += 1;
    for (const { query, expected, problems } of queries) {
      const row = { kind: query.kind, result: 'threw', matched: false };
      result.attempts.push(row);
      const answer = app.ask(query);
      row.result = answer.result;
      row.selection = answer.selection;
      row.coverage = answer.coverage;
      row.matched = answer.result === expected;
      if (answer.result === 'unsupported') {
        row.unsupportedFields = answer.value?.unsupportedFields ?? [];
        row.matched &&= problems.every(field => row.unsupportedFields.includes(field));
      }
      if (!row.matched) result.failures++;
      increment(result.results, `${query.kind}:${answer.result}`);
      increment(result.selections, `${query.kind}:${answer.selection}`);
      increment(result.coverages, `${query.kind}:${answer.coverage}`);
      observeAnswer(result, query.kind, answer.value);
      observeContinuations(result, query.kind, answer.continuations ?? []);
    }
    if (result.failures === 0) result.status = 'completed';
  } catch (error) {
    if (!result.openedApps && isNoAureliaAppOpenError(error)) {
      result.status = 'skipped:no-aurelia-app';
      result.skippedProjects += 1;
      increment(result.results, 'skipped:no-aurelia-app');
      return result;
    }
    result.failures += 1;
    increment(result.results, `error:${error?.name ?? 'unknown'}`);
  } finally {
    runtime?.retireWorkspaceIncarnation();
  }
  return result;
}

function isNoAureliaAppOpenError(error) {
  const message = error?.message ?? '';
  return typeof message === 'string' && message.includes('no aurelia-app project was found');
}

function observeAnswer(result, queryKind, value) {
  if (value == null || typeof value !== 'object') {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (Array.isArray(child)) {
      increment(result.counts, `${queryKind}:${key}`, child.length);
    } else if (typeof child === 'number') {
      increment(result.counts, `${queryKind}:${key}`, child);
    }
  }
  const diagnosticRows = Array.isArray(value.rows)
    ? value.rows.filter((row) => row != null && typeof row === 'object' && 'diagnosticKind' in row)
    : [];
  for (const row of diagnosticRows) {
    increment(result.diagnostics, `${queryKind}:${row.diagnosticKind ?? 'unknown'}`);
  }
}

function observeContinuations(result, queryKind, continuations) {
  increment(result.counts, `${queryKind}:continuations`, continuations.length);
  for (const continuation of continuations) {
    increment(result.counts, `${queryKind}:continuation:${continuation.kind}`);
  }
}

function combineResults(results) {
  const aggregate = {
    roots: results.length,
    openedApps: 0,
    skippedProjects: 0,
    failures: 0,
    results: new Map(),
    selections: new Map(),
    coverages: new Map(),
    counts: new Map(),
    diagnostics: new Map(),
  };
  for (const result of results) {
    aggregate.openedApps += result.openedApps;
    aggregate.skippedProjects += result.skippedProjects;
    aggregate.failures += result.failures;
    addCounts(aggregate.results, result.results);
    addCounts(aggregate.selections, result.selections);
    addCounts(aggregate.coverages, result.coverages);
    addCounts(aggregate.counts, result.counts);
    addCounts(aggregate.diagnostics, result.diagnostics);
  }
  return aggregate;
}

function addCounts(target, source) {
  for (const [key, count] of source) {
    increment(target, key, count);
  }
}

function increment(map, key, count = 1) {
  map.set(key, (map.get(key) ?? 0) + count);
}

function projectShapeAllowed(shapeKind) {
  if (projectShapeFilter == null) {
    return true;
  }
  return projectShapeFilter.has(shapeKind);
}

function pressureProjectShapeFilter() {
  const raw = process.env.SEMANTIC_RUNTIME_PRESSURE_PROJECT_SHAPES;
  if (raw == null || raw.trim().length === 0 || raw.trim() === 'all') {
    return null;
  }
  const values = splitCliList(raw);
  if (!values.every(value => Object.values(SemanticProjectShapeKind).includes(value))) {
    throw new Error('Unknown pressure project shape.');
  }
  return new Set(values);
}

function fixtureRootLabel(root) {
  for (const { prefix, rootDir } of [{ prefix: 'pressure', rootDir: pressureFixtureRoot },
    ...pressureRootSelectionConfig.fixtureCollections]) {
    const relative = path.relative(rootDir, root);
    if (relative && !path.isAbsolute(relative) && !relative.startsWith('..') && !relative.includes(path.sep)) {
      return prefix + ':' + relative;
    }
  }
  return 'input';
}

function safeStoreKey(value) {
  return value.replace(/[^a-z0-9._:-]/gi, '_');
}
