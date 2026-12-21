import path from 'node:path';
import { hookParameterContrast, sensitiveRoutingParameterKey } from '@aurelia-ls/semantic-runtime';
import type {
  SemanticNavigationParameterLevel as Level,
  SemanticNavigationParameterProjection as Projection,
  SemanticNavigationParameterReader as Reader,
  SemanticNavigationParameterRead as Read,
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
  // A by-route bucket can be a friendly path, not a declared route ID.
  const id = level.routeId == null ? '' : ' [' + show(JSON.stringify(level.routeId)) + ']';
  return show(level.component ?? level.pattern ?? 'route') + id;
}

function supplied({ key, value }: { key: string; value: string | null }) {
  if (value == null) return show(key);
  return show(key) + '=' + (sensitiveRoutingParameterKey(key) ? '[value hidden]' : show(JSON.stringify(value)));
}

function supplies(chain: readonly Level[], root?: string, key?: string | null) {
  return chain.flatMap(level => {
    const fields = level.path.filter(entry => key == null || key === entry.key);
    if (!fields.length) return [];
    const site = level.source ? ' · ' + location(root, level.source) : '';
    return ['  ' + contributor(level) + (level.pattern ? ' · ' + show(level.pattern) : '') + site + ': '
      + fields.map(supplied).join(', ')];
  });
}

// The issuer already determined which route contributes and in which
// order. Never merge by spelling or derive a winner from a type argument.
function resultText({ key, values, reason, ownUndefined }: Result, chain: readonly Level[], strategy: Projection['mergeStrategy']) {
  const title = show(key) + ': ';
  const why = reason ? ' (' + show(reason) + ')' : '';
  if (values == null) return title + 'not established' + why;
  if (ownUndefined) return title + 'undefined (own path property)' + why;
  if (!values.length) return title + 'not supplied' + why;
  if (sensitiveRoutingParameterKey(key)) return title + 'value hidden' + why;
  const entries = values.map(entry => ({
    source: entry.origin === 'query' ? 'query' : contributor(chain.find(item => item.depth === entry.depth)),
    id: entry.routeId == null ? null : JSON.stringify(entry.routeId),
    value: entry.value == null ? null : JSON.stringify(entry.value),
  }));
  const keyed = strategy === 'by-route';
  if (!keyed && strategy !== 'append') {
    return title + entries.map(item => (item.value == null ? 'retained value unknown' : show(item.value))
      + ' from ' + item.source).join(', ') + why;
  }
  // One contribution is still an array or a keyed record. Keep the
  // literal separate from its explanation; a retained value isn't null.
  const positions = entries.map((item, index) => keyed ? item.id ?? 'unknown key' : '[' + index + ']');
  const sources = entries.map((item, index) => show(positions[index]!) + ' ' + item.source);
  if (entries.some(item => item.value == null || (keyed && item.id == null))) {
    return title + entries.map((item, index) => sources[index] + ': '
      + (item.value == null ? 'retained value unknown' : show(item.value))).join(', ') + why;
  }
  const literal = keyed ? '{' + entries.map(item => item.id + ':' + item.value).join(',') + '}'
    : '[' + entries.map(item => item.value).join(',') + ']';
  return title + show(literal) + ' from ' + sources.join(', ') + why;
}

// Hook inputs are local to the node being entered. A helper called
// inside loading remains a helper; the containing method isn't evidence.
function routeLevels(read: Read, chain: readonly Level[], depth = chain.at(-1)?.depth) {
  return depth == null ? [] : chain.filter(level => read.hook ? level.depth === depth : level.depth <= depth);
}

function semantics(read: Read, includesQuery: boolean | null) {
  if (read.channel === 'next.params') return 'own path only';
  if (read.hook && includesQuery) return 'own path first · query enabled';
  const query = includesQuery == null ? 'query inclusion unknown' : includesQuery ? 'includes query' : 'excludes query';
  return read.hook ? 'own path · ' + query : query;
}

function readLabel(read: Read) {
  if (read.hook) return read.hook + ' · ' + read.channel;
  return read.label ? show(read.label) + ' · getRouteParameters' : 'getRouteParameters';
}

function reading(read: Projection, chain: readonly Level[], root?: string, key?: string | null, selected = false) {
  const entries = read.results.filter(entry => key != null ? key === entry.key : entry.values?.length !== 0
    || entry.ownUndefined || read.declaredKeys.includes(entry.key) || read.usedKeys?.includes(entry.key));
  const title = [read.owner, readLabel(read), read.hook ? null : read.mergeStrategy]
    .filter((part): part is string => !!part).map(show).join(' · ');
  const site = location(root, read.method ?? read.source);
  const query = read.hook || read.includesQuery !== false || entries.some(entry => entry.values?.length === 0)
    ? ' · ' + semantics(read, read.includesQuery) : '';
  const result = entries.map(entry => resultText(entry, chain, read.mergeStrategy)).join('; ');
  const detail = (result || 'no result established')
    + (read.reason && !entries.some(entry => entry.reason === read.reason) ? ' · ' + show(read.reason) : '');
  return selected ? detail : '  ' + title + query + ' → ' + detail + ' · ' + site;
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

/** Only shorten an issuer-approved pair. Abbreviating either half of a
 * value can identify a different record, so omit the literals together. */
export function hookCue(parameters: SemanticNavigationParameters): string | null {
  const pair = hookParameterContrast(parameters);
  if (!pair) return null;
  const { key, hook, channel, own, fresh, label } = pair;
  const cue = oneLine(`If called · ${key} · ${hook} ${channel} → ${own} · fresh ${label ?? 'helper'} → ${fresh}`);
  return cue.length <= 180 ? cue : 'Hook and fresh helper can read different values. Inspect both sources.';
}

export function parameterLines(parameters: SemanticNavigationParameters, root?: string) {
  const { chain, query, reads, reason } = parameters;
  return bounded([
    'Fresh parameter reads for this instruction only. A reused component may retain older values.',
    ...(reads.some(read => read.hook)
      ? ['Hook inputs if called. Available values do not prove which keys the hook used.'] : []),
    ...(reason ? ['  ' + show(reason)] : []),
    ...supplies(chain, root),
    ...(query?.length ? ['  Query: ' + query.map(supplied).join(', ')] : []),
    ...reads.map(read => reading(read, chain, root)),
  ]);
}

/** A read selects code, not a current navigation. Even a single known
 * incoming operation is only an example and can have several placements. */
export function readerLines(
  reader: Reader, root: string | undefined, count: number | null, selection?: Source | null,
) {
  const { read, key, owners, incoming, reason } = reader;
  const label = readLabel(read);
  const title = 'Route parameter read · ' + label + (key == null ? '' : ' · ' + show(key))
    + (read.hook ? ' · if called' : ' · ' + show(read.mergeStrategy));
  const known = read.method ?? read.source;
  const header = [
    title,
    ...(read.reason ? [show(read.reason)] : []),
    ...(reason && reason !== read.reason ? [show(reason)] : []),
    incoming ? 'No live value. A reused component may retain older values.'
      : 'No live value. A type annotation does not supply a parameter.',
    ...(read.mergeStrategy === 'unknown' ? ['Which value wins depends on the options.'] : []),
  ];
  const details = [
    ...(selection && key != null ? ['Selected key: ' + location(root, selection)] : []),
    (read.hook ? 'Hook input: ' : 'getRouteParameters: ') + location(root, known),
    ...(owners.length > 1 ? [`${owners.length} possible placements shown; no active placement selected.`] : []),
    ...owners.flatMap(owner => {
      const paths = supplies(routeLevels(read, owner.chain), root, key);
      const query = semantics(read, owner.includesQuery);
      return [
        'In ' + owner.chain.map(contributor).join(' → ') + ' · active ' + profileName(owner.activeProfile ?? 'unknown') + ' · ' + query,
        ...(owner.reason ? [show(owner.reason)] : []),
        ...paths,
        ...(!paths.length && key != null && !owner.reason ? [
          (read.hook ? '  No local path declaration for ' : '  No path declaration for ') + show(key)
            + (owner.includesQuery === false || read.channel === 'next.params' ? '.' : '; the query may supply it.'),
        ] : []),
      ];
    }),
  ];
  if (incoming == null) {
    return bounded([...header, ...details, root ? 'Request saved examples to see values at specific inputs.'
      : 'For saved examples use aurelia_app_query with queryKind=navigation-context and includeIncoming=true at this position.']);
  }
  const lines = bounded(header);
  lines.push(!count ? 'No matching saved inputs were established. Other callers may exist.'
    : `Showing ${incoming.length} of ${count} saved example placements. Other callers may exist.`);
  for (const example of incoming) {
    const { source, row, selection } = example;
    const chain = row.parameters?.chain ?? [];
    // The full authored operation can also contain an unrelated sensitive
    // value. Its exact source remains available without echoing the literal.
    const hidden = chain.some(level => level.path.some(entry => sensitiveRoutingParameterKey(entry.key)))
      || row.parameters?.query?.some(entry => sensitiveRoutingParameterKey(entry.key));
    lines.push(...bounded([
      'For ' + location(root, selection ?? source) + ' → ' + reading(example.read, chain, root, key, true),
      '  ' + (hidden ? '[input value hidden]' : show(example.text)) + (row.placement ? ' · ' + show(row.placement) : '')
        + ' · active ' + profileName(row.activeProfile ?? 'unknown'),
      ...supplies(routeLevels(example.read, chain, example.read.depth), root, key),
    ]));
  }
  return [...lines, ...bounded(details)];
}
