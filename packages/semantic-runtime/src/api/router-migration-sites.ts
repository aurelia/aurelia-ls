import { semanticFrameworkProfileLabel } from '../framework/versions.js';
import {
  answer, bindSemanticRuntimePageInput, COMPLETE_COLLECTION_ANSWER_OPTIONS,
  NON_APPLICABLE_ANSWER_OPTIONS, pageProjectedRows,
} from './answer-helpers.js';
import { SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerResult, type SemanticRuntimeAnswer } from './contracts.js';
import type { RouterMigrationSiteEvidence } from '../router/migration.js';
import type {
  SemanticRouterMigrationCounts as Counts, SemanticRouterMigrationDifference as Difference,
  SemanticRouterMigrationEntry as Entry, SemanticRouterMigrationSite as Site,
  SemanticRouterMigrationRequest, SemanticRouterMigrationSitesResult,
} from './router-migration.js';

/** Prioritize changed destinations and ambiguous evidence over URL-only
 * differences and controls. Ties keep the inventory's stable source order. */
const priority: readonly Difference[] = [
  'destination', 'parameters', 'viewport', 'failure', 'reentry', 'address', 'href', 'generation', 'other',
];

export interface MigrationSiteGroup {
  readonly all: readonly Entry[];
  readonly differences: readonly Difference[];
  readonly checks: readonly string[];
  readonly descriptions: readonly string[];
  readonly order: number;
}

export function describeMigrationSite(
  all: readonly Entry[], evidence: (rowId: string) => RouterMigrationSiteEvidence | undefined, signal?: AbortSignal,
): MigrationSiteGroup {
  const channels = new Set<Difference>();
  const checks = new Set<string>();
  const descriptions = new Map<string, number>();
  for (const entry of all) {
    signal?.throwIfAborted();
    const facts = evidence(entry.id);
    if (entry.status === 'changed') {
      const description = describe(entry, facts?.differences ?? []);
      const rank = priority.findIndex(kind => facts?.differences.includes(kind));
      descriptions.set(description, Math.min(descriptions.get(description) ?? priority.length,
        rank < 0 ? priority.length : rank));
      if (facts?.differences.length) {
        for (const kind of facts.differences) channels.add(kind);
      } else channels.add('other');
    }
    for (const check of facts?.history ?? []) checks.add(check);
    entry.manualChecks.forEach((text, index) => {
      if (index !== facts?.reminder) checks.add(text);
    });
  }
  const differences = priority.filter(kind => channels.has(kind));
  const uncertain = all.some(entry => entry.status === 'gap' || entry.status === 'unknown');
  const order = differences.length ? priority.indexOf(differences[0]!)
    : uncertain ? priority.length : all.some(entry => entry.status === 'unchanged') ? priority.length + 1 : priority.length + 2;
  const sorted = [...descriptions].sort((a, b) => a[1] - b[1]).map(([text]) => text);
  return { all, differences, checks: [...checks], descriptions: sorted, order };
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
  const lead = counts.changed < counts.rows ? `${counts.changed} of ${counts.rows} placements changed · ` : '';
  const others = descriptions.length > 1 ? ` · +${descriptions.length - 1} other outcome${descriptions.length === 2 ? '' : 's'}` : '';
  return lead + descriptions[0]! + others + (partial ? ' · Additional unresolved placements' : '');
}

function* searchable(rows: readonly Entry[]) {
  for (const row of rows) {
    for (const result of [row.before, row.after, row.legacy]) {
      if (!result) continue;
      yield result.href;
      yield result.address;
      for (const target of [result.destination, result.reload, result.copied, result.saved, result.previousHref, result.previousAddress]) {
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
  const { all, differences, checks } = group;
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
  const observations = <T>(key: string, values: readonly (T | null)[]) => {
    const distinct = [...new Set(values)];
    if (distinct.length > 8) omissions.add(key);
    return distinct.slice(0, 8);
  };
  // A non-router or unidentified call need not have a registration at
  // all. Do not present missing ownership as another unknown installation.
  const registrations = all.filter(entry => entry.registration != null
    || entry.installedVersion != null || entry.activeProfile != null);
  const counts = count(all);
  const owners = distinct('owners', all.map(entry => entry.omissions.includes('owner') ? null : entry.owner), 8);
  const placements = distinct('placements', all.map(entry => entry.placement), 8);
  const searchTerms = distinct('searchTerms', searchable(all), 32, 2048);
  const title = summary(group, counts);
  if (title.length > 256) omissions.add('summary');
  const manualChecks = distinct('manualChecks', checks, 10);
  return {
    siteId: row.siteId, rowId: row.id, source: row.source, kind: row.kind, operation: row.operation, text: row.text,
    counts, matching: all === matching ? counts : count(matching), owners, placements, differences,
    installedVersions: observations('installedVersions', registrations.map(entry =>
      entry.omissions.includes('installedVersion') ? null : entry.installedVersion)),
    activeProfiles: observations('activeProfiles', registrations.map(entry => entry.activeProfile)),
    summary: title.length > 256 ? 'See placement details for this comparison.' : title, searchTerms, manualChecks, omissions: [...omissions],
  };
}

/** Sites are disjoint, so matching placement counts (including overlap
 * across status buckets) can be combined without retaining each member. */
function pageCounts(rows: readonly Site[]): Counts {
  const sitesByStatus = { changed: 0, unchanged: 0, unknown: 0, notOurs: 0, gap: 0 };
  const total = { ...sitesByStatus, sitesByStatus, rows: 0, sites: 0, template: 0, imperative: 0, guard: 0 };
  const statuses = ['changed', 'unchanged', 'unknown', 'notOurs', 'gap'] as const;
  for (const { matching } of rows) {
    total.rows += matching.rows;
    total.sites += matching.sites;
    total.template += matching.template;
    total.imperative += matching.imperative;
    total.guard += matching.guard;
    for (const key of statuses) {
      total[key] += matching[key];
      sitesByStatus[key] += matching.sitesByStatus[key];
    }
  }
  return total;
}

export const migrationRetentionLimit = 4 * 1024 * 1024;
export type MigrationSpan = readonly [file: number, start: number, end: number];

/** Construction only. Charge each exact file spelling and body once, plus every
 * location and its reference. Keep neither the table nor its JSON keys once
 * retention is impossible. The detached projection still has every location. */
export class MigrationRecords<T extends object> {
  private readonly table = new Map<string, T>();
  private readonly fileIds = new Map<string, number>();
  readonly files: string[] = [];
  // A retention charge, not the wire size. Once over the limit it remains
  // a lower bound: the rest of the records are only used by this request.
  bytes = 0;

  constructor(private readonly limit = migrationRetentionLimit) {}

  span({ filePath, start, end }: Site['source']): MigrationSpan {
    let file = this.fileIds.get(filePath);
    if (file == null) {
      file = this.files.length;
      this.files.push(filePath);
      this.fileIds.set(filePath, file);
      this.bytes += Buffer.byteLength(JSON.stringify(filePath));
    }
    return [file, start, end];
  }

  record<L extends object>(location: L, body: T): L & { readonly body: T } {
    let shared: T | undefined;
    if (this.bytes <= this.limit) {
      const encoded = JSON.stringify(body);
      shared = this.table.get(encoded);
      this.bytes += Buffer.byteLength(JSON.stringify(location)) + Uint32Array.BYTES_PER_ELEMENT;
      if (!shared) this.bytes += Buffer.byteLength(encoded);
      if (this.bytes <= this.limit && !shared) this.table.set(encoded, body);
    }
    if (this.bytes > this.limit && this.table.size) this.table.clear();
    return { ...location, body: shared ?? body };
  }
}

export function migrationSource(files: readonly string[], [file, start, end]: MigrationSpan): Site['source'] {
  return { filePath: files[file]!, start, end };
}

type SiteBody = Omit<Site, 'siteId' | 'rowId' | 'source'>;
type SiteLocation = Pick<Site, 'siteId' | 'rowId'> & { readonly span: MigrationSpan; readonly body: SiteBody };
type SiteReplay = (id: string, signal?: AbortSignal) => Site;
type SiteHeader = Omit<SemanticRouterMigrationSitesResult, 'rows' | 'pageCounts' | 'summary'>;

/** A single filter's detached, source-addressed projection. The full inventory
 * can be too large to retain. Share repeated descriptions, never locations,
 * and never use this index in place of a placement proof or an edit trial. */
export class RouterMigrationSiteIndex {
  readonly bytes: number;
  readonly projectKey: string;
  private readonly locations: readonly (SiteLocation | string)[];
  private readonly files: readonly string[];
  private readonly replay?: SiteReplay;
  private readonly limited: boolean;

  constructor(
    readonly selector: string,
    private readonly header: SiteHeader,
    private readonly sourceSummary: string,
    private readonly coverage: SemanticRuntimeAnswerCoverage,
    sites: Iterable<Site>,
    fallback?: { readonly budget: number; readonly replay: SiteReplay },
  ) {
    this.projectKey = header.projectKey;
    const records = new MigrationRecords<SiteBody>(fallback?.budget);
    const locations: SiteLocation[] = [];
    let order: string[] | undefined;
    let limited = false;
    for (const { siteId, rowId, source, ...body } of sites) {
      limited ||= body.omissions.length > 0;
      if (order) {
        order.push(siteId);
        continue;
      }
      locations.push(records.record({ siteId, rowId, span: records.span(source) }, body));
      if (fallback && records.bytes > fallback.budget) {
        // The placement bounds reserve this order and matching membership.
        // Never rebuild all summaries to advance a small continuation.
        order = locations.map(row => row.siteId);
        locations.length = 0;
        this.replay = fallback.replay;
      }
    }
    this.locations = order ?? locations;
    this.files = order ? [] : records.files;
    this.bytes = order ? (order.length + header.selected.rows) * Uint32Array.BYTES_PER_ELEMENT : records.bytes;
    this.limited = limited;
  }

  sitePage(
    request: SemanticRouterMigrationRequest,
    queryKey: string,
  ): SemanticRuntimeAnswer<SemanticRouterMigrationSitesResult> {
    if (queryKey !== this.selector) throw new Error('Router site index belongs to a different selection.');
    const { revision, target, activeProfile, totals, selected, selectionProblem } = this.header;
    const { page, rows } = pageProjectedRows(this.locations, bindSemanticRuntimePageInput(request.page, {
      queryKey, epochKey: revision, orderingKey: 'router-migration:source-site:1',
    }, {
      maxSize: Math.min(request.pagePolicy?.maxSize ?? 200, 200),
      maxRowsJsonBytes: Math.min(request.pagePolicy?.maxRowsJsonBytes ?? 256 * 1024, 256 * 1024),
    }), location => {
      request.signal?.throwIfAborted();
      if (typeof location === 'string') return this.replay!(location, request.signal);
      const { siteId, rowId, span, body } = location;
      return { siteId, rowId, source: migrationSource(this.files, span), ...structuredClone(body) };
    }, { unboundCursorBasis: () => revision });
    const invalid = selectionProblem != null || page.cursorProblem != null;
    const summary = page.cursorProblem?.message ?? (selectionProblem != null
      ? 'This site is not part of the current review. Restart without an identifier or cursor.'
      : `${semanticFrameworkProfileLabel(activeProfile)} → ${semanticFrameworkProfileLabel(target)}: `
        + `${totals.sites} site(s), ${totals.rows} placement(s); ${totals.sitesByStatus.changed} site(s) with changed placements. `
        + `Showing ${rows.length} of ${selected.sites} selected site(s).${this.sourceSummary}`);
    const manualChecks = this.limited ? [
      ...this.header.manualChecks,
      'Some site summaries are abbreviated. Open all placements for the available evidence and check any remaining omissions.',
    ] : this.header.manualChecks;
    const coverage = this.limited && this.coverage === SemanticRuntimeAnswerCoverage.Complete
      ? SemanticRuntimeAnswerCoverage.Truncated : this.coverage;
    return answer(invalid ? SemanticRuntimeAnswerResult.Invalid : SemanticRuntimeAnswerResult.Answered, summary, {
      ...this.header, rows, pageCounts: pageCounts(rows), manualChecks: invalid ? [] : manualChecks, summary,
    }, {
      ...(invalid ? NON_APPLICABLE_ANSWER_OPTIONS : { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage }), page,
    });
  }
}
