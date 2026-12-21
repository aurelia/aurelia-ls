import path from 'node:path';
import {
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  type SemanticNavigationContext,
  type SemanticNavigationContextRow,
  type SemanticNavigationLevel,
  type SemanticRouterMigrationDestination,
  type SemanticRuntimeAnalysisBasis,
  type SemanticRuntimePageInput,
  type SemanticRuntimeSourceCursorInput,
} from '@aurelia-ls/semantic-runtime';
import { profileName } from './framework-review.js';
import { oneLine } from './router-migration.js';

const policy = { maxSize: 6, maxRowsJsonBytes: 12 * 1024 };
type Row = SemanticNavigationContextRow;

// Never turn a prefix of a path or a component name into a plausible
// answer. Keep ordinary values intact in structured content.
function label(value: string | null | undefined, limit = 200) {
  return value == null ? 'not established' : value.length > limit ? '[long value omitted]' : value;
}

function table(level: SemanticNavigationLevel | null) {
  return label(level?.component ?? level?.label);
}

function target(destination: SemanticRouterMigrationDestination | null) {
  if (!destination) return 'not established';
  const id = destination.id == null ? '' : ' (ID ' + label(JSON.stringify(destination.id)) + ')';
  const params = Object.keys(destination.parameters).length ? ' ' + label(JSON.stringify(destination.parameters)) : '';
  const viewport = destination.viewport && destination.viewport !== 'default' ? ' @' + label(destination.viewport) : '';
  return label(destination.component) + id + params + viewport;
}

// Different lookup strategies can reach the same registration. Conversely,
// two different route IDs can invoke the same class with different data.
function differs(from: SemanticRouterMigrationDestination, to: SemanticRouterMigrationDestination | null) {
  return to != null && (from.component !== to.component || from.id !== to.id || from.viewport !== to.viewport
    || Object.keys(from.parameters).length !== Object.keys(to.parameters).length
    || Object.entries(from.parameters).some(([name, value]) => to.parameters[name] !== value));
}

function failure(disposition?: string) {
  switch (disposition) {
    case 'no-match': return 'No matching route';
    case 'no-href': return 'No generated href';
    case 'throws': return 'Instruction throws';
    case 'rejected': return 'Navigation rejected';
    default: return 'Navigation fails';
  }
}

function placement(row: Row, link: boolean, shared: boolean): string[] {
  const { receiver, explicitContext, prefix, parentSteps, matched, status, outcome } = row;
  const levels = row.chain.map(table);
  const chain = levels.length > 6 ? [levels[0], '…', ...levels.slice(-3)] : levels;
  const place = shared && row.placement ? ' · ' + label(row.placement) : '';
  const declared = row.owner && row.chain.at(-1)?.component !== row.owner ? ' · owner ' + label(row.owner) : '';
  const origin = (receiver === 'template' ? 'template' : receiver ?? 'unknown receiver')
    + (explicitContext ? ', explicit context' : row.context === 'root' ? ', app root' : '');
  const mode = row.mode === 'id' ? 'ID' : row.mode === 'id-or-path' ? 'ID or path' : row.mode;
  const why = prefix === 'parent' ? 'after ../' + (parentSteps && parentSteps > 1 ? ' × ' + parentSteps : '')
    : prefix === 'absolute' ? 'absolute path' : prefix === 'relative' ? 'relative' : null;
  const search = [why, mode].filter(Boolean).join(', ');
  const from = row.origin ? 'From ' + table(row.origin) + ' (' + origin + ')' : origin + ' · origin not established';
  const lines = [
    'In ' + (chain.length ? chain.join(' → ') : 'not established') + declared + place + ' · active ' + profileName(label(row.activeProfile)),
    '  ' + from + ' · Lookup ' + table(row.start) + (search ? ' (' + search + ')' : ''),
  ];
  const destination = outcome?.destination;
  const detail = row.reason ?? outcome?.summary;
  if (status === 'generated') {
    // The generator returns a value; it did not write the browser's URL.
    lines.push('  Generated path ' + label(JSON.stringify(outcome?.address ?? null)) + ' · no navigation.');
    if (detail) lines.push('  ' + label(detail, 640));
    return lines;
  }
  if ((status === 'planned' || status === 'unknown') && destination) {
    const how = destination.match === 'id' ? 'ID' : destination.match;
    const match = 'Match ' + how + (matched ? ' in ' + table(matched) : '') + (row.ancestor ? ' (ancestor)' : '');
    const warnings = [
      ...(link && differs(destination, outcome.copied) ? ['Copied link differs'] : []),
      ...(differs(destination, outcome.reload) ? ['Reload differs'] : []),
    ];
    lines.push('  ' + [...warnings, match, (status === 'unknown' ? 'Conditional target ' : 'Target ') + target(destination)].join(' · '));
    if (status === 'unknown' && detail) lines.push('  ' + label(detail, 640));
  } else {
    const state = status === 'failure' ? failure(outcome?.disposition) : status === 'native' ? 'No router click' : 'Target not established';
    lines.push('  ' + state + (row.failureCode ? ' ' + row.failureCode : '') + (detail ? ': ' + label(detail, 640) : ''));
  }
  if (link && outcome?.href != null) {
    const role = status === 'failure' ? 'Generated href' : 'href';
    lines.push('  ' + role + ' ' + label(JSON.stringify(outcome.href)) + ' · Copied link → ' + target(outcome.copied));
  }
  if (status === 'planned' && outcome?.address != null) {
    lines.push('  Written address ' + label(JSON.stringify(outcome.address)) + ' · Reload → ' + target(outcome.reload));
  }
  return lines;
}

/** Preserve placement order and typed uncertainty. Never select one of
 * several mounts by label or derive lookup from a URL. An oversized
 * placement still occupies its own slot, so a later one is reachable. */
export function navigationReview(
  value: SemanticNavigationContext, basis: SemanticRuntimeAnalysisBasis | undefined,
  selector?: { projectKey: string; workspaceRoot: string; cursor: SemanticRuntimeSourceCursorInput; page?: SemanticRuntimePageInput },
) {
  const counts: Partial<Record<Row['status'], number>> = {};
  const placements = value.rows.map(row => {
    counts[row.status] = (counts[row.status] ?? 0) + 1;
    return Buffer.byteLength(JSON.stringify(row)) <= policy.maxRowsJsonBytes - 2 ? row
      : { status: row.status, omitted: 'Placement exceeds the detail budget.' };
  });
  const request = selector?.page;
  const { rows, page } = pageSemanticRuntimeRows(placements, bindSemanticRuntimePageInput({
    size: request?.size ?? policy.maxSize, cursor: request?.cursor,
  }, {
    queryKey: JSON.stringify(['active-navigation', basis?.semanticWorkspaceKey, selector?.projectKey, selector?.cursor]),
    epochKey: JSON.stringify([basis?.revision, value.selection, value.rows]),
    orderingKey: 'active-navigation-placements-v1',
  }, policy));
  const omitted: string[] = [];
  function field<K extends Exclude<keyof SemanticNavigationContext, 'rows'>>(key: K) {
    const entry = value[key];
    if (entry == null || Buffer.byteLength(JSON.stringify(entry)) <= 1024) return entry;
    omitted.push(key);
    return null;
  }
  const context = {
    kind: value.kind, operation: field('operation'), text: field('text'), source: field('source'),
    selection: field('selection'), reason: field('reason'), placementCount: placements.length, counts, rows, omitted,
  };
  const total = context.placementCount;
  const input = context.text == null ? context.operation ?? context.kind ?? 'navigation'
    : (context.kind === 'template' ? '' : (context.operation ?? 'call') + ' ') + label(context.text);
  const at = context.selection;
  const file = at && selector ? path.relative(selector.workspaceRoot, at.filePath).split(path.sep).join('/') : at?.filePath;
  const lines = !total && !at ? [] : [
    'Route context · ' + input
      + (at ? ' · selected ' + label(file) + '@' + at.start + '..' + at.end : ''),
    ...(total > 1 || total > rows.length
      ? [`${rows.length} of ${total} placements · ` + Object.entries(counts).map(([k, n]) => n + ' ' + k).join(', ')
        + (total > 1 ? '. No single current placement selected.' : '.')] : []),
    ...(context.reason ? [label(context.reason)] : []),
    ...rows.flatMap(row => 'omitted' in row ? [row.status + ': ' + row.omitted] : placement(row, context.kind === 'template', total > 1)),
    ...(omitted.length ? ['Over budget: ' + omitted.join(', ') + '.'] : []),
    ...(total ? ['Static prediction before guards, not a live navigation.'] : []),
  ].map(oneLine);
  return { context, page, lines };
}
