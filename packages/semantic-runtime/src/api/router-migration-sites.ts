import type { RouterMigrationSiteEvidence } from '../router/migration.js';
import type {
  SemanticRouterMigrationCounts as Counts, SemanticRouterMigrationDifference as Difference,
  SemanticRouterMigrationEntry as Entry, SemanticRouterMigrationSite as Site,
} from './router-migration.js';

/** Prioritize changed destinations and ambiguous evidence over URL-only
 * differences and controls. Ties keep the inventory's stable source order. */
const priority: readonly Difference[] = [
  'destination', 'parameters', 'viewport', 'failure', 'reentry', 'address', 'href', 'generation', 'other',
];

export interface MigrationSiteGroup {
  readonly all: readonly Entry[];
  readonly differences: readonly Difference[];
  readonly history: readonly string[];
  readonly descriptions: readonly string[];
  readonly order: number;
}

export function groupMigrationSites(
  rows: readonly Entry[], evidence: ReadonlyMap<string, RouterMigrationSiteEvidence>, signal?: AbortSignal,
): readonly MigrationSiteGroup[] {
  const groups = new Map<string, Entry[]>();
  for (const row of rows) {
    signal?.throwIfAborted();
    const group = groups.get(row.siteId);
    if (group == null) groups.set(row.siteId, [row]);
    else group.push(row);
  }
  return [...groups.values()].map(all => {
    const channels = new Set<Difference>();
    const checks = new Set<string>();
    const descriptions = new Set<string>();
    for (const entry of all) {
      const facts = evidence.get(entry.id);
      if (entry.status === 'changed') {
        descriptions.add(describe(entry, facts?.differences ?? []));
        if (facts?.differences.length) for (const kind of facts.differences) channels.add(kind);
        else channels.add('other');
      }
      for (const check of facts?.history ?? []) checks.add(check);
    }
    const differences = priority.filter(kind => channels.has(kind));
    const uncertain = all.some(entry => entry.status === 'gap' || entry.status === 'unknown');
    const order = differences.length ? priority.indexOf(differences[0]!)
      : uncertain ? priority.length : all.some(entry => entry.status === 'unchanged') ? priority.length + 1 : priority.length + 2;
    return { all, differences, history: [...checks], descriptions: [...descriptions], order };
  }).sort((a, b) => a.order - b.order);
}

/** Keep the disagreement itself visible. Names alone do not identify a
 * mounted route, and a generated value isn't the result of a navigation. */
function describe(row: Entry, differences: readonly Difference[]): string {
  const { before, after } = row;
  if (!before || !after || row.status !== 'changed') return row.reason;
  const from = before.destination;
  const to = after.destination;
  const arrow = (left: string | null, right: string | null) => `${left ?? 'none'} → ${right ?? 'none'}`;
  const name = (destination: typeof from) => {
    if (!destination) return null;
    return destination.component + (destination.id != null ? ` (${destination.id})` : '');
  };
  if (differences.includes('generation')) {
    if (before.disposition === 'generated' && after.disposition === 'generated') {
      return 'Generated path ' + arrow(before.address, after.address);
    }
    return `${before.summary} → ${after.summary}`;
  }
  if (differences.includes('failure')) {
    return arrow(from?.component ?? before.summary, to?.component ?? after.summary);
  }
  if (from && to) {
    if (differences.includes('destination')) {
      const via = from.match === to.match ? '' : ' · ' + arrow(from.match, to.match);
      return from.component !== to.component ? arrow(from.component, to.component) + via
        : from.id !== to.id ? arrow(name(from), name(to)) + via : `${from.component} · different route mount${via}`;
    }
    if (differences.includes('parameters')) {
      const keys = new Set([...Object.keys(from.parameters), ...Object.keys(to.parameters)]);
      const changed = [...keys].filter(key => from.parameters[key] !== to.parameters[key]);
      return from.component + ' · ' + changed.map(key =>
        key + ': ' + arrow(from.parameters[key] ?? null, to.parameters[key] ?? null)).join(', ');
    }
    if (differences.includes('viewport')) return from.component + ' · viewport ' + arrow(from.viewport, to.viewport);
  }
  const prefix = from && to ? from.component + ' · ' : '';
  if (differences.includes('address')) return prefix + 'Written URL ' + arrow(before.address, after.address);
  if (differences.includes('href')) return prefix + 'href ' + arrow(before.href, after.href);
  if (differences.includes('reentry')) {
    if (name(before.reload) !== name(after.reload)) return prefix + 'Reload ' + arrow(name(before.reload), name(after.reload));
    if (name(before.copied) !== name(after.copied)) return prefix + 'Copy ' + arrow(name(before.copied), name(after.copied));
    return prefix + 'Reopening the URL changes the route or its values.';
  }
  return row.reason;
}

function summary(group: MigrationSiteGroup, counts: Counts): string {
  const { all, descriptions } = group;
  const partial = counts.unknown + counts.gap;
  if (!counts.changed) {
    if (partial) return all.find(row => row.status === 'gap' || row.status === 'unknown')!.reason;
    if (counts.notOurs === counts.rows) return all[0]!.reason;
    if (counts.unchanged !== counts.rows) return 'Some placements are not router operations.';
    const targets = new Set(all.map(row => row.before?.destination?.component));
    if (targets.size === 1) {
      const [target] = targets;
      if (target) return target + ' · No modeled difference.';
    }
    return all.length === 1 ? all[0]!.reason : 'No modeled difference across placements.';
  }
  const lead = counts.changed < counts.rows ? `${counts.changed} of ${counts.rows} change · ` : '';
  const others = descriptions.length > 1 ? ` · +${descriptions.length - 1} other outcomes` : '';
  return lead + descriptions[0]! + others + (partial ? ' · Additional unresolved placements' : '');
}

function* searchable(rows: readonly Entry[]) {
  for (const row of rows) {
    for (const result of [row.before, row.after, row.legacy]) {
      if (!result) continue;
      yield result.href;
      yield result.address;
      for (const target of [result.destination, result.reload, result.copied, result.saved]) {
        if (!target) continue;
        yield target.component;
        yield target.id;
        yield target.viewport;
        for (const [key, value] of Object.entries(target.parameters)) yield key + '=' + value;
      }
    }
  }
}

/** Do not abbreviate a URL into another actionable address. The original
 * unfiltered placement page remains the source of the complete evidence. */
export function projectMigrationSite(
  group: MigrationSiteGroup, matching: readonly Entry[], count: (rows: readonly Entry[]) => Counts,
): Site {
  const { all, differences, history } = group;
  const row = matching[0]!;
  const omissions = new Set(all.flatMap(entry => entry.omissions));
  const distinct = (key: string, values: Iterable<string | null | undefined>, max: number, budget = 4096) => {
    const kept = new Set<string>();
    for (const text of values) {
      if (!text || kept.has(text)) continue;
      if (text.length > 512 || kept.size >= max || text.length > budget) {
        omissions.add(key);
        continue;
      }
      kept.add(text);
      budget -= text.length;
    }
    return [...kept];
  };
  const counts = count(all);
  const owners = distinct('owners', all.map(entry => entry.owner), 8);
  const placements = distinct('placements', all.map(entry => entry.placement), 8);
  const searchTerms = distinct('searchTerms', searchable(all), 32, 2048);
  const title = summary(group, counts);
  if (title.length > 256) omissions.add('summary');
  const manualChecks = distinct('manualChecks', [...history, ...all.flatMap(entry => entry.manualChecks)], 10);
  return {
    siteId: row.siteId, rowId: row.id, source: row.source, kind: row.kind, operation: row.operation, text: row.text,
    counts, matching: all === matching ? counts : count(matching), owners, placements, differences,
    summary: title.length > 256 ? 'See placement details for this comparison.' : title, searchTerms, manualChecks, omissions: [...omissions],
  };
}
