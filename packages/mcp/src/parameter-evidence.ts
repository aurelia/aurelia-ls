import path from 'node:path';
import type {
  SemanticNavigationParameterLevel as Level,
  SemanticNavigationParameterProjection as Projection,
  SemanticNavigationParameterReader as Reader,
  SemanticNavigationParameterResult as Result,
  SemanticNavigationParameters,
  SemanticRouterMigrationSource as Source,
} from '@aurelia-ls/semantic-runtime';
import { profileName } from './framework-review.js';
import { oneLine } from './router-migration.js';

// Keep authored text on its own line. An elided identifier, query array or
// parameter must not masquerade as the value that would be read.
function show(value: string) {
  return value.length > 180 ? '[long value omitted]' : oneLine(value);
}

function location(root: string | undefined, source: Source) {
  const file = root ? path.relative(root, source.filePath).split(path.sep).join('/') : source.filePath;
  return show(file) + '@' + source.start + '..' + source.end;
}

function contributor(level: Level | undefined) {
  if (!level) return 'unresolved route';
  const id = level.routeId == null ? '' : ' (ID ' + show(JSON.stringify(level.routeId)) + ')';
  return show(level.component ?? level.pattern ?? 'route') + id;
}

function supplies(chain: readonly Level[], root?: string, key?: string | null) {
  return chain.flatMap(level => {
    const fields = level.path.filter(entry => key == null || key === entry.key);
    if (!fields.length) return [];
    const site = level.source ? ' · ' + location(root, level.source) : '';
    return ['  ' + contributor(level) + (level.pattern ? ' · ' + show(level.pattern) : '') + site + ': '
      + fields.map(entry => show(entry.key) + (entry.value == null ? '' : '=' + show(JSON.stringify(entry.value)))).join(', ')];
  });
}

// The issuer already determined which route contributes and in which
// order. Never merge by spelling or derive a winner from a type argument.
function resultText({ key, values, reason }: Result, chain: readonly Level[]) {
  const why = reason ? ' (' + show(reason) + ')' : '';
  const parts = values?.map(entry => {
    const value = entry.value == null ? 'retained value unknown' : show(JSON.stringify(entry.value));
    const owner = entry.origin === 'query' ? 'query' : contributor(chain.find(item => item.depth === entry.depth));
    return value + ' from ' + owner;
  });
  return show(key) + ': ' + (parts == null ? 'not established' : parts.length ? parts.join(', ') : 'not supplied') + why;
}

function reading(read: Projection, chain: readonly Level[], root?: string, key?: string | null) {
  const entries = read.results.filter(entry => key != null ? key === entry.key
    : entry.values?.length !== 0 || read.declaredKeys.includes(entry.key));
  const title = [read.owner, read.label, read.mergeStrategy].filter((part): part is string => !!part).map(show).join(' · ');
  const site = location(root, read.method ?? read.source);
  const query = read.includesQuery == null ? ' · query inclusion unknown' : read.includesQuery ? ' · includes query' : '';
  const result = entries.map(entry => resultText(entry, chain)).join('; ');
  return '  ' + title + query + ' · ' + site + ' → ' + (result || 'no result established')
    + (read.reason ? ' · ' + show(read.reason) : '');
}

function bounded(lines: string[]) {
  const shown: string[] = [];
  let budget = 3200;
  for (const line of lines) {
    budget -= Buffer.byteLength(line) + 1;
    if (budget < 0) {
      shown.push('  Additional parameter evidence in structured content.');
      break;
    }
    shown.push(line);
  }
  return shown;
}

export function parameterLines(parameters: SemanticNavigationParameters, root?: string) {
  const { chain, query, reads, reason } = parameters;
  return bounded([
    'Parameters for this instruction only:',
    ...(reason ? ['  ' + show(reason)] : []),
    ...supplies(chain, root),
    ...(query?.length ? ['  Query: ' + query.map(entry => show(entry.key) + '=' + show(JSON.stringify(entry.value))).join(', ')] : []),
    ...reads.map(read => reading(read, chain, root)),
  ]);
}

/** A read selects code, not a current navigation. Even a single known
 * incoming operation is only an example and can have several placements. */
export function readerLines(
  reader: Reader, root: string | undefined, count: number | null,
) {
  const { read, key, owners, incoming, reason } = reader;
  const title = 'Route parameter read' + (read.label ? ' · ' + show(read.label) : '') + (key == null ? '' : ' · ' + show(key))
    + ' · ' + show(read.mergeStrategy) + ' · ' + location(root, read.method ?? read.source);
  const header = [
    title,
    ...(read.reason ? [show(read.reason)] : []),
    ...(reason && reason !== read.reason ? [show(reason)] : []),
    'No live value. A type annotation does not supply a parameter.',
    ...(read.mergeStrategy === 'unknown' ? ['Which value wins depends on the options.'] : []),
    ...owners.flatMap(owner => {
      const paths = supplies(owner.chain, root, key);
      const query = owner.includesQuery == null ? 'query inclusion unknown'
        : owner.includesQuery ? 'includes query' : 'excludes query';
      return [
        'In ' + owner.chain.map(contributor).join(' → ') + ' · active ' + profileName(owner.activeProfile ?? 'unknown') + ' · ' + query,
        ...(owner.reason ? [show(owner.reason)] : []),
        ...paths,
        ...(!paths.length && key != null && !owner.reason ? ['  Not declared in this path.'] : []),
      ];
    }),
  ];
  if (incoming == null) {
    header.push(root ? 'Request saved examples to see values at specific inputs.'
      : 'Use includeIncoming=true on this navigation-context query for saved examples.');
    return bounded(header);
  }
  const lines = bounded(header);
  if (count) lines.push('A reused component may retain a value from a previous navigation.');
  lines.push(!count ? 'No matching saved inputs were established. Other callers may exist.'
    : `Examples: ${incoming.length} of ${count} observed incoming placements. Not a complete caller list.`);
  for (const example of incoming) {
    const { source, row, selection } = example;
    const chain = row.parameters?.chain ?? [];
    lines.push(...bounded([
      'For ' + location(root, selection ?? source) + ' · ' + show(example.text)
        + (row.placement ? ' · ' + show(row.placement) : '') + ' · active ' + profileName(row.activeProfile ?? 'unknown'),
      ...supplies(chain, root, key),
      reading(example.read, chain, root, key),
    ]));
  }
  return lines;
}
