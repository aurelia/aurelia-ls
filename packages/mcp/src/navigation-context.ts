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
  const params = Object.keys(destination.parameters).length ? ' ' + label(JSON.stringify(destination.parameters)) : '';
  const viewport = destination.viewport && destination.viewport !== 'default' ? ' @' + label(destination.viewport) : '';
  return label(destination.component) + params + viewport;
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
    'In ' + (chain.length ? chain.join(' → ') : 'not established') + declared + place + ' · active ' + label(row.activeProfile),
    '  ' + from + ' · Lookup ' + table(row.start) + (search ? ' (' + search + ')' : ''),
  ];
  const destination = outcome?.destination;
  if (status === 'planned' && destination) {
    const how = destination.match === 'id' ? 'ID' : destination.match;
    const match = 'Match ' + how + (matched ? ' in ' + table(matched) : '') + (row.ancestor ? ' (ancestor)' : '');
    lines.push('  ' + match + ' · Target ' + target(destination));
  } else {
    const state = status === 'failure' ? 'Lookup failed' : status === 'native' ? 'Native link'
      : status === 'generated' ? 'Generated only' : 'Target not established';
    lines.push('  ' + state + (row.failureCode ? ' ' + row.failureCode : '')
      + (row.reason || outcome?.summary ? ': ' + label(row.reason ?? outcome?.summary, 640) : ''));
  }
  if (link && outcome?.href != null) {
    const role = status === 'failure' ? 'Generated href' : 'href';
    lines.push('  ' + role + ' ' + label(JSON.stringify(outcome.href)) + ' · Copied link → ' + target(outcome.copied));
  }
  if (outcome?.address != null) {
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
