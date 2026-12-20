import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SemanticAppQueryKind as Kind } from '../out/api/contracts.js';
import {
  semanticAppQueryCatalogRow,
  unsupportedSemanticAppQuerySelectorFields,
} from '../out/api/app-query-catalog.js';
import { splitCliList } from './pressure-root-selection.mjs';

// The workload is curated; the query shape belongs to the public catalog.
export const defaultPressureKinds = [
  Kind.Summary, Kind.AppOverview, Kind.SourceFiles, Kind.AppDiagnostics, Kind.AppDiagnosticSummary,
  Kind.TypeScriptDiagnostics, Kind.TemplateDiagnostics, Kind.OpenSeams, Kind.OpenSeamSummary,
  Kind.OpenSeamSites, Kind.AppTopology, Kind.ResourceDefinitions, Kind.ResourceIssues, Kind.RuntimeControllers,
  Kind.RuntimeWatchers, Kind.BindingValueChannelSummary, Kind.BindingDataFlowSummary,
  Kind.BindingObservedDependencySummary, Kind.StateStores, Kind.I18nTranslationKeys, Kind.RouterOverview,
];

/**
 * @typedef {import('../out/api/contracts.js').SemanticAppQuery} PressureQuery
 * @typedef {{ kinds?: Kind[], unsupported?: Kind[], size?: number,
 *   cursor?: PressureQuery['cursor'], newName?: string, resourceKey?: string }} PressureOptions
 * @param {PressureOptions} options
 * @returns {{query: PressureQuery, expected: 'unsupported' | 'answered', problems: readonly string[]}[]}
 */
export function pressureQueries({ kinds = defaultPressureKinds, unsupported = [], size = 40, cursor, newName, resourceKey }) {
  const requested = [...new Set([...kinds, ...unsupported])];
  if (!requested.length) throw new Error('Empty pressure query selection.');
  if (kinds.some(kind => unsupported.includes(kind))) throw new Error('Conflicting pressure query expectations.');
  const plans = requested.map(kind => {
    const row = semanticAppQueryCatalogRow(kind);
    const query = { kind };
    if (row.pagingKind === 'row-sample') query.rowPageSize = Math.min(size, 20);
    else if (row.supportsPaging) query.page = { size };
    if (kind === Kind.AppTopology) query.includeTypeSurfaces = true;
    if (row.requiresCursor) {
      if (!cursor) throw new Error(`${kind} requires --cursor <file:line:character> (zero-based).`);
      query.cursor = cursor;
    }
    if (newName && (kind === Kind.TemplateRename || kind === Kind.TemplateRenameFromTypeScript)) query.newName = newName;
    if (kind === Kind.ResourceAvailabilityExplanation && resourceKey) query.resourceIdentityKey = resourceKey;
    const expected = unsupported.includes(kind) ? 'unsupported' : 'answered';
    const problems = unsupportedSemanticAppQuerySelectorFields(query);
    if (problems.length && expected !== 'unsupported') {
      throw new Error(`${kind} cannot run: ${problems.join(', ')}. For a resource identity use --resource-key.`);
    }
    return { query, expected, problems };
  });
  for (const [option, field, value] of [
    ['cursor', 'cursor', cursor], ['new-name', 'newName', newName], ['resource-key', 'resourceIdentityKey', resourceKey],
  ]) {
    if (value && !plans.some(({ query }) => field in query)) throw new Error(`No selected query uses --${option}.`);
  }
  return plans;
}

function kindFor(value) {
  const match = Object.values(Kind).find(kind => kind === value)
    ?? Object.entries(Kind).find(([key]) => key.toLowerCase() === value.toLowerCase())?.[1];
  if (!match) throw new Error(`Unknown app-api pressure query '${value}'.`);
  return match;
}

export function parseAppPressure(args, env = process.env) {
  /** @type {PressureOptions & {rootArgs: string[], plan: boolean}} */
  const options = { rootArgs: [], plan: false };
  const kinds = [];
  const unsupported = [];
  let size = env.SEMANTIC_RUNTIME_PRESSURE_QUERY_PAGE_SIZE ?? '40';
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === '--plan') {
      options.plan = true;
      continue;
    }
    if (!['--query', '--queries', '--expect-unsupported', '--cursor', '--new-name', '--resource-key',
      '--rows', '--page-size', '--pageSize'].includes(option)) {
      options.rootArgs.push(option);
      continue;
    }
    const value = args[++i]?.trim();
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${option}.`);
    switch (option) {
      case '--query':
      case '--queries':
      case '--expect-unsupported': {
        const list = splitCliList(value).flatMap(group => group.split(/\s+/u)).map(kindFor);
        (option === '--expect-unsupported' ? unsupported : kinds).push(...list);
        break;
      }
      case '--cursor': {
        const match = /^(.+):(\d+):(\d+)$/u.exec(value);
        if (!match || !Number.isSafeInteger(+match[2]) || !Number.isSafeInteger(+match[3])) {
          throw new Error('Expected --cursor <file:line:character> (zero-based).');
        }
        options.cursor = { filePath: match[1], line: +match[2], character: +match[3] };
        break;
      }
      case '--new-name': options.newName = value; break;
      case '--resource-key': options.resourceKey = value; break;
      default: size = value;
    }
  }
  if (!/^\d+$/u.test(size) || !Number.isSafeInteger(+size)) throw new Error('Expected a non-negative integer page size.');
  options.size = +size;
  if (kinds.length || unsupported.length) options.kinds = kinds;
  options.unsupported = unsupported;
  return options;
}

export function requirePressureCursor(roots, cursor) {
  if (!cursor) return;
  for (const [index, root] of roots.entries()) {
    let line;
    try {
      line = readFileSync(path.resolve(root, cursor.filePath), 'utf8').split(/\r\n?|\n/u)[cursor.line];
    } catch {
      throw new Error(`Cannot read the cursor file for input ${index + 1}.`);
    }
    if (line == null || cursor.character > line.length) throw new Error(`Cursor outside the file for input ${index + 1}.`);
  }
}
