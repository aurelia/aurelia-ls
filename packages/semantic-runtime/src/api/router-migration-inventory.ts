import { createHash } from 'node:crypto';
import path from 'node:path';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  frameworkRevision, isRouterMigrationTarget, SEMANTIC_ROUTER_MIGRATION_TARGETS, semanticFrameworkProfileLabel,
  type SemanticFrameworkProfile, type SemanticRouterMigrationTarget,
} from '../framework/versions.js';
import { SourceFileRole, SourceLanguage } from '../kernel/address.js';
import type { RouterMigrationSiteEvidence } from '../router/migration.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  answer, assertSemanticRuntimePageInput, bindSemanticRuntimePageInput, COMPLETE_COLLECTION_ANSWER_OPTIONS,
  NON_APPLICABLE_ANSWER_OPTIONS, pageProjectedRows,
} from './answer-helpers.js';
import type { SemanticRuntimeAnalysisReceipt, SemanticRuntimeAnalysisReceiptBuilder } from './analysis-receipt.js';
import { SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerResult, type SemanticRuntimeAnswer } from './contracts.js';
import {
  SEMANTIC_ROUTER_MIGRATION_KINDS, SEMANTIC_ROUTER_MIGRATION_STATUSES,
  type SemanticRouterMigrationCounts, type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationOutcome, type SemanticRouterMigrationRequest,
  type SemanticRouterMigrationResult, type SemanticRouterMigrationRow, type SemanticRouterMigrationSource,
  type SemanticRouterMigrationSitesResult,
} from './router-migration.js';
import {
  describeMigrationSite, MigrationRecords, migrationRetentionLimit, migrationSource, type MigrationSpan,
  projectMigrationSite, RouterMigrationSiteIndex,
} from './router-migration-sites.js';

const order = 'router-migration:source-placement:1';
const ownerLimit = 512;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** Pin selectors before any reentrant host access. Only the cancellation signal is deliberately live. */
export function captureMigrationRequest(input: SemanticRouterMigrationRequest): SemanticRouterMigrationRequest {
  const { projectKey, target, status, kind, owner, rowId, siteId, source, page, pagePolicy, inquiryProfile, signal } = input;
  for (const selector of [owner, rowId, siteId]) {
    if (selector != null && (typeof selector !== 'string' || selector.length === 0)) {
      throw new TypeError('Router migration owner, rowId and siteId must be nonempty strings when supplied.');
    }
  }
  for (const value of [source, page, pagePolicy]) {
    if (value != null && (typeof value !== 'object' || Array.isArray(value))) {
      throw new TypeError('Router migration source, page and pagePolicy must be objects when supplied.');
    }
  }
  return {
    projectKey, target, status, kind, owner, rowId, siteId, inquiryProfile, signal,
    source: source == null ? undefined : { filePath: source.filePath, offset: source.offset },
    page: page == null ? undefined : { size: page.size, cursor: page.cursor },
    pagePolicy: pagePolicy == null ? undefined : { maxSize: pagePolicy.maxSize, maxRowsJsonBytes: pagePolicy.maxRowsJsonBytes },
  };
}

/** Continuations belong to one review, not to the page size, client or transport budget. */
export function migrationSelectorKey(request: SemanticRouterMigrationRequest, workspaceKey: string): string {
  const { projectKey, target, kind, status, owner, source, rowId, siteId } = request;
  // JSON.stringify would otherwise alias non-finite sizes to the cached default page.
  assertSemanticRuntimePageInput(request.page);
  if (!projectKey) throw new Error('Router migration requires an explicit projectKey.');
  if (!isRouterMigrationTarget(target)) {
    throw new Error('Choose a pinned router target: ' + SEMANTIC_ROUTER_MIGRATION_TARGETS.join(', ') + '.');
  }
  if ((kind != null && !SEMANTIC_ROUTER_MIGRATION_KINDS.includes(kind))
    || (status != null && !SEMANTIC_ROUTER_MIGRATION_STATUSES.includes(status))) {
    throw new Error('Unsupported router migration kind or status.');
  }
  if (source != null && (!path.isAbsolute(source.filePath)
    || (source.offset != null && (!Number.isSafeInteger(source.offset) || source.offset < 0)))) {
    throw new Error('Router migration source requires an absolute path and an optional non-negative UTF-16 offset.');
  }
  if ((request.page?.cursor != null && typeof request.page.cursor !== 'string')
    || (request.page?.cursor?.length ?? 0) > 512 || (rowId?.length ?? 0) > 128 || (siteId?.length ?? 0) > 128) {
    throw new RangeError('Oversized router migration cursor or identifier.');
  }
  return digest(JSON.stringify([
    'router-migration', workspaceKey, projectKey, target, frameworkRevision(target), kind, status, owner,
    source == null ? null : canonicalTypeSystemPath(source.filePath), source?.offset, rowId, siteId,
  ]));
}

function sourceKey(source: SemanticRouterMigrationSource | null | undefined) {
  return source == null ? null : [canonicalTypeSystemPath(source.filePath), source.start, source.end];
}

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface MigrationSourceCoverage {
  readonly discoveryLimit: string | null;
  readonly unreviewed: readonly string[];
}

/** Match compiler units to boot admissions, not to observed links. A file without a unit is not a site. */
export function migrationSourceCoverage(
  store: KernelStoreReadView,
  { project, templates }: AureliaAppWorldProjectEmission,
  signal?: AbortSignal,
): MigrationSourceCoverage {
  const { sourceDiscovery, sourceOwnership, workspaceRootDir } = project;
  const discoveryLimit = !sourceDiscovery?.truncated ? null
    : sourceDiscovery.skippedDirectoryCycle ? 'Source discovery stopped at a directory cycle.'
    : sourceDiscovery.maxFiles == null ? 'Source discovery stopped early.'
    : `Source discovery stopped at maxFiles=${sourceDiscovery.maxFiles}.`;
  const compiled = new Set<string>();
  const { appCompilations, authoringCompilations } = templates.frontDoor;
  for (const units of [appCompilations, authoringCompilations]) {
    for (const { unit } of units) {
      signal?.throwIfAborted();
      const file = sourceFileAddressForAddress(store, unit.templateSource.sourceAddressHandle);
      if (file != null) compiled.add(canonicalTypeSystemPath(sourceFileAddressHostPath(workspaceRootDir, file)));
    }
  }
  const unreviewed: string[] = [];
  for (const [file, source] of sourceOwnership.readAdmissionsByCanonicalHostPath()) {
    signal?.throwIfAborted();
    if (source.role === SourceFileRole.Template && source.language === SourceLanguage.Html && !compiled.has(file)) {
      unreviewed.push(source.path);
    }
  }
  return { discoveryLimit, unreviewed: unreviewed.sort(lexical) };
}

interface PlacementBody extends Omit<SemanticRouterMigrationEntry, 'id' | 'siteId' | 'source'> {
  readonly evidence?: RouterMigrationSiteEvidence;
  readonly ownerDigest?: string;
}

interface Placement extends Pick<SemanticRouterMigrationEntry, 'id' | 'siteId'> {
  readonly span: MigrationSpan;
  readonly body: PlacementBody;
}

/** Authored spans usually advance together, including repeated identical mounts.
 * Nested expressions and alternate file spellings need not: keep the original
 * order and fall back to the exact overlap predicate for such files. */
class SourcePlacements {
  private readonly rows: Placement[] = [];
  private ordered = true;

  add(row: Placement): void {
    const last = this.rows.at(-1)?.span;
    if (last && (last[1] > row.span[1] || last[2] > row.span[2])) this.ordered = false;
    this.rows.push(row);
  }

  candidates(offset: number | undefined): readonly Placement[] {
    if (offset == null || !this.ordered) return this.rows;
    let low = 0;
    let high = this.rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.rows[mid]!.span[2] <= offset) low = mid + 1;
      else high = mid;
    }
    while (high < this.rows.length && this.rows[high]!.span[1] <= offset) high++;
    return this.rows.slice(low, high);
  }
}

function projectGroup(group: ReturnType<typeof describeMigrationSite>, matches: ReadonlySet<string> | null) {
  const matching = matches == null ? group.all : group.all.filter(row => matches.has(row.id));
  return projectMigrationSite(group, matching, count);
}

function count(rows: readonly (SemanticRouterMigrationEntry | Placement)[]): SemanticRouterMigrationCounts {
  const sites = new Set<string>();
  const statuses = { changed: 0, unchanged: 0, unknown: 0, notOurs: 0, gap: 0 };
  const sitesByStatus = { ...statuses };
  const seen = new Set<string>();
  const kinds = { template: 0, imperative: 0, guard: 0 };
  for (const row of rows) {
    const { siteId } = row;
    const { status, kind } = 'body' in row ? row.body : row;
    const key = status === 'not-ours' ? 'notOurs' : status;
    sites.add(siteId);
    statuses[key]++;
    kinds[kind]++;
    const group = siteId + ':' + key;
    if (!seen.has(group)) {
      seen.add(group);
      sitesByStatus[key]++;
    }
  }
  return { rows: rows.length, sites: sites.size, ...statuses, ...kinds, sitesByStatus };
}

/** Bound examples without turning a shortened address or a partial alternative into advice. */
function boundEvidence(row: SemanticRouterMigrationRow): SemanticRouterMigrationRow & { omissions: string[] } {
  const omissions: string[] = [];
  function excerpt(key: string, text: string, limit: number): string {
    if (text.length <= limit) return text;
    omissions.push(key);
    return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';
  }
  function outcome(key: string, value: SemanticRouterMigrationOutcome | null): SemanticRouterMigrationOutcome | null {
    if (value == null || Buffer.byteLength(JSON.stringify(value)) <= 8192) return value;
    omissions.push(key);
    return null;
  }
  const alternatives = row.alternatives.slice(0, 6).filter(item => Buffer.byteLength(JSON.stringify(item)) <= 1024);
  if (alternatives.length !== row.alternatives.length) omissions.push('alternatives');
  const manualChecks = row.manualChecks.slice(0, 8).map(text => excerpt('manualChecks', text, 512));
  if (manualChecks.length !== row.manualChecks.length) omissions.push('manualChecks');
  const omitVersion = (row.installedVersion?.length ?? 0) > 128;
  if (omitVersion) omissions.push('installedVersion');
  return {
    ...row,
    operation: excerpt('operation', row.operation, 128),
    text: excerpt('text', row.text, 2048),
    installedVersion: omitVersion ? null : row.installedVersion,
    owner: row.owner == null ? null : excerpt('owner', row.owner, ownerLimit),
    placement: row.placement == null ? null : excerpt('placement', row.placement, 512),
    reason: excerpt('reason', row.reason, 2048),
    before: outcome('before', row.before),
    after: outcome('after', row.after),
    legacy: outcome('legacy', row.legacy),
    alternatives, manualChecks,
    omissions: [...new Set(omissions)],
  };
}

/** A detached, ordered cohort. Only selected page rows are copied across the public API boundary. */
export class RouterMigrationInventory {
  readonly revision: string;
  readonly totals: SemanticRouterMigrationCounts;
  private readonly storage: number;
  private readonly files: readonly string[];
  private readonly rows: readonly Placement[];
  private readonly byId = new Map<string, number>();
  private readonly bySite = new Map<string, Placement[]>();
  private readonly byFile = new Map<string, SourcePlacements>();
  private lastSelection?: { key: string; selected: readonly Placement[]; counts: SemanticRouterMigrationCounts };
  private readonly manualChecks: readonly string[];
  private siteIndex?: RouterMigrationSiteIndex;
  private readonly truncated: boolean;
  private readonly sourceSummary: string;
  private readonly hasUnreviewedTemplates: boolean;

  constructor(
    readonly projectKey: string,
    private readonly projectRoot: string,
    private readonly activeProfile: SemanticFrameworkProfile,
    private readonly target: SemanticRouterMigrationTarget,
    private readonly basisRevision: string,
    rows: readonly SemanticRouterMigrationRow[],
    signal?: AbortSignal,
    sources?: MigrationSourceCoverage,
    evidence?: ReadonlyMap<SemanticRouterMigrationRow, RouterMigrationSiteEvidence>,
  ) {
    const ordered = rows.map(row => {
      signal?.throwIfAborted();
      const source = sourceKey(row.source);
      const site = JSON.stringify([source, row.kind, row.operation]);
      const owner = JSON.stringify([sourceKey(row.registration), sourceKey(row.ownerSource),
        sourceKey(row.placementSource), row.placement, row.owner]);
      return { row, site, owner, fingerprint: digest(JSON.stringify(row)) };
    }).sort((a, b) => lexical(a.row.source.filePath, b.row.source.filePath)
      || a.row.source.start - b.row.source.start || a.row.source.end - b.row.source.end
      || lexical(a.site, b.site) || lexical(a.owner, b.owner) || lexical(a.fingerprint, b.fingerprint));
    const hash = createHash('sha256').update(JSON.stringify([
      order, projectKey, projectRoot, activeProfile, target, frameworkRevision(target), basisRevision,
    ]));
    const { discoveryLimit = null, unreviewed = [] } = sources ?? {};
    this.hasUnreviewedTemplates = unreviewed.length !== 0;
    if (discoveryLimit != null || this.hasUnreviewedTemplates) hash.update(JSON.stringify([discoveryLimit, unreviewed]));
    for (const { fingerprint } of ordered) hash.update(fingerprint);
    this.revision = hash.digest('base64url');
    const records = new MigrationRecords<PlacementBody>();
    this.rows = ordered.map(({ row, site }, ordinal) => {
      signal?.throwIfAborted();
      const { source, ...fields } = boundEvidence(row);
      const id = digest(`${this.revision}:row:${ordinal}`);
      const siteId = digest(`${this.revision}:site:${site}`);
      const placement = records.record({ span: records.span(source), id, siteId }, {
        ...fields, evidence: evidence?.get(row),
        ...(row.owner != null && row.owner.length > ownerLimit ? { ownerDigest: digest(JSON.stringify(row.owner)) } : {}),
      });
      this.byId.set(id, ordinal);
      const members = this.bySite.get(siteId) ?? [];
      members.push(placement);
      this.bySite.set(siteId, members);
      const file = canonicalTypeSystemPath(source.filePath);
      const authored = this.byFile.get(file) ?? new SourcePlacements();
      authored.add(placement);
      this.byFile.set(file, authored);
      return placement;
    });
    this.files = records.files;
    // Three secondary indexes and one filtered selection reference these same locations.
    this.storage = records.bytes + 4 * Uint32Array.BYTES_PER_ELEMENT * this.rows.length;
    this.totals = count(this.rows);
    const abbreviated = this.rows.some(row => row.body.omissions.length > 0);
    this.truncated = abbreviated || discoveryLimit != null;
    const unreviewedCount = `${unreviewed.length} unreviewed HTML template candidate(s)`;
    const examples = unreviewed.slice(0, 3).map(file => JSON.stringify(file)).filter(file => file.length <= 128);
    this.sourceSummary = (discoveryLimit == null ? '' : ' ' + discoveryLimit)
      + (this.hasUnreviewedTemplates ? ` ${unreviewedCount}.` : '');
    this.manualChecks = [
      ...(discoveryLimit == null ? [] : [`${discoveryLimit} Counts cover only observed sites. Increase the file limit and repeat the review.`]),
      ...(this.hasUnreviewedTemplates ? [
        `${unreviewedCount} without a compiler unit` + (examples.length ? ` (e.g. ${examples.join(', ')})` : '')
        + '. Check whether the app uses these files. No navigation sites were inferred from them.',
      ] : []),
      ...(activeProfile === target ? ['The proposal is already active. This is not a review against the installed router.'] : []),
      ...(this.totals.rows === 0 ? ['No sites were observed. Verify source coverage and router registration.'] : []),
      ...(this.totals.gap ? ['Review coverage gaps before relying on counts.'] : []),
      ...(this.totals.unknown ? ['Resolve unknown owners and runtime inputs before choosing alternatives.'] : []),
      ...(abbreviated ? ['Some evidence is abbreviated. Check the original source for fields listed in omissions.'] : []),
      'Check guards, activation and saved URLs in the application. Static destinations are not completed navigations.',
    ];
  }

  /** Reserve one ordinal for site order and one for filter membership per placement.
   * If summaries would exceed the balance, the retained index can replay just a page. */
  get bytes(): number {
    return this.storage + Math.max(2 * Uint32Array.BYTES_PER_ELEMENT * this.rows.length, this.siteIndex?.bytes ?? 0);
  }

  private expand({ span, id, siteId, body }: Placement): SemanticRouterMigrationEntry {
    const { evidence: _evidence, ownerDigest: _digest, ...fields } = body;
    return { source: migrationSource(this.files, span), ...fields, id, siteId };
  }

  private describe(site: readonly Placement[], signal?: AbortSignal) {
    return describeMigrationSite(site.map(row => this.expand(row)), id => this.rows[this.byId.get(id)!]!.body.evidence, signal);
  }

  private replay(matches: ReadonlySet<string> | null, siteId: string, signal?: AbortSignal) {
    return projectGroup(this.describe(this.bySite.get(siteId)!, signal), matches);
  }

  private select(request: SemanticRouterMigrationRequest, key: string, authoredSource: boolean) {
    const { source, status, kind, owner, rowId, siteId, signal } = request;
    signal?.throwIfAborted();
    const file = source == null ? null : canonicalTypeSystemPath(source.filePath);
    const authored = file == null ? undefined : this.byFile.get(file);
    if (!authoredSource && !authored) {
      throw new Error('Router migration source must belong to the selected project or an observed dependency.');
    }
    const unfiltered = rowId == null && siteId == null && status == null && kind == null && owner == null && file == null;
    if (unfiltered) return { selected: this.rows, counts: this.totals, selectionProblem: null };
    if (this.lastSelection?.key === key) return { ...this.lastSelection, selectionProblem: null };

    // Membership is independent of intersection: two valid but unrelated ids select zero rows.
    const ordinal = rowId == null ? undefined : this.byId.get(rowId);
    const members = siteId == null ? undefined : this.bySite.get(siteId);
    const selectionProblem = rowId != null && ordinal == null ? 'row-not-found' : siteId != null && !members ? 'site-not-found' : null;
    if (selectionProblem) return { selected: [], counts: count([]), selectionProblem } as const;

    const offset = source?.offset;
    const byId = ordinal == null ? members : [this.rows[ordinal]!];
    const candidates = byId ?? (file == null ? this.rows : authored?.candidates(offset) ?? []);
    const ownerKey = owner != null && owner.length > ownerLimit ? digest(JSON.stringify(owner)) : null;
    const selected = candidates.filter(row => {
      signal?.throwIfAborted();
      const fields = row.body;
      const { ownerDigest } = fields;
      const [pathId, start, end] = row.span;
      return (siteId == null || row.siteId === siteId)
        && (status == null || fields.status === status) && (kind == null || fields.kind === kind)
        && (owner == null || (ownerKey == null ? fields.owner === owner && ownerDigest == null : ownerDigest === ownerKey))
        && (file == null || !byId || canonicalTypeSystemPath(this.files[pathId]!) === file)
        && (offset == null || (start <= offset && offset < end));
    });
    const counts = count(selected);
    this.lastSelection = { key, selected, counts };
    return { selected, counts, selectionProblem: null };
  }

  page(
    request: SemanticRouterMigrationRequest,
    queryKey: string,
    authoredSource = true,
  ): SemanticRuntimeAnswer<SemanticRouterMigrationResult> {
    const target = this.target;
    const { selected, counts, selectionProblem } = this.select(request, queryKey, authoredSource);
    const { page, rows } = pageProjectedRows(selected, bindSemanticRuntimePageInput(request.page, {
      queryKey, epochKey: this.revision, orderingKey: order,
    }, {
      maxSize: Math.min(request.pagePolicy?.maxSize ?? 200, 200),
      maxRowsJsonBytes: Math.min(request.pagePolicy?.maxRowsJsonBytes ?? 256 * 1024, 256 * 1024),
    }), placement => {
      request.signal?.throwIfAborted();
      // One clone per placement: shared fields may not alias siblings in the caller's answer.
      return structuredClone(this.expand(placement));
    }, { unboundCursorBasis: () => this.revision });
    const totals = this.totals;
    const invalid = selectionProblem != null || page.cursorProblem != null;
    const summary = page.cursorProblem?.message ?? (selectionProblem != null
      ? 'This selection is not part of the current review. Restart without an identifier or cursor.'
      : `${semanticFrameworkProfileLabel(this.activeProfile)} → ${semanticFrameworkProfileLabel(target)}: `
        + `${totals.sites} site(s), ${totals.rows} placement(s); ${totals.changed} changed, ${totals.unchanged} unchanged, `
        + `${totals.unknown} unknown, ${totals.notOurs} not ours, ${totals.gap} coverage gap(s). `
        + `Showing ${rows.length} of ${selected.length} selected.${this.sourceSummary}`);
    const value: SemanticRouterMigrationResult = {
      projectKey: this.projectKey, projectRoot: this.projectRoot, activeProfile: this.activeProfile,
      target, targetRevision: frameworkRevision(target)!, revision: this.revision,
      totals, selected: counts, pageCounts: count(rows), rows, selectionProblem,
      manualChecks: invalid ? [] : this.manualChecks, summary,
    };
    return answer(invalid ? SemanticRuntimeAnswerResult.Invalid : SemanticRuntimeAnswerResult.Answered, summary, value,
      { ...this.coverage(invalid), page });
  }

  sitePage(
    request: SemanticRouterMigrationRequest,
    queryKey: string,
    authoredSource = true,
  ): SemanticRuntimeAnswer<SemanticRouterMigrationSitesResult> {
    if (request.rowId != null) throw new TypeError('Select a complete router site, not a placement row.');
    const { signal } = request;
    signal?.throwIfAborted();
    if (this.siteIndex?.selector === queryKey) return this.siteIndex.sitePage(request, queryKey);
    const { selected, counts, selectionProblem } = this.select(request, queryKey, authoredSource);
    // Expand only matching sites, but use every placement in each. The first matching
    // placement need not be the first authored one, so keep the original tie order.
    const matches = selected === this.rows ? null : new Set(selected.map(row => row.id));
    const sites = matches == null ? [...this.bySite.values()]
      : [...new Set(selected.map(row => this.bySite.get(row.siteId)!))]
        .sort((a, b) => this.byId.get(a[0]!.id)! - this.byId.get(b[0]!.id)!);
    const groups = sites.map(site => this.describe(site, signal)).sort((a, b) => a.order - b.order);
    function* project() {
      for (const group of groups) {
        signal?.throwIfAborted();
        yield projectGroup(group, matches);
      }
    }
    const index = new RouterMigrationSiteIndex(queryKey, {
      projectKey: this.projectKey, projectRoot: this.projectRoot, activeProfile: this.activeProfile,
      target: this.target, targetRevision: frameworkRevision(this.target)!, revision: this.revision,
      inventoryBasisRevision: this.basisRevision, totals: this.totals, selected: counts,
      selectionProblem, manualChecks: this.manualChecks,
    }, this.sourceSummary, this.coverage(false).coverage, project(), this.bytes > migrationRetentionLimit ? undefined : {
      budget: migrationRetentionLimit - this.storage, replay: this.replay.bind(this, matches),
    });
    const result = index.sitePage(request, queryKey);
    if (result.result === SemanticRuntimeAnswerResult.Answered) this.siteIndex = index;
    return result;
  }

  /** If the full evidence cannot fit, retain only the detached selection.
   * It cannot satisfy a different filter, a placement page or an edit. */
  retainedView(): RouterMigrationInventory | RouterMigrationSiteIndex {
    return this.bytes > migrationRetentionLimit && this.siteIndex ? this.siteIndex : this;
  }

  private coverage(invalid: boolean) {
    const { totals } = this;
    const open = totals.rows === 0 || totals.unknown > 0 || totals.gap > 0 || this.hasUnreviewedTemplates
      || this.activeProfile === this.target;
    return {
      ...(invalid ? NON_APPLICABLE_ANSWER_OPTIONS : COMPLETE_COLLECTION_ANSWER_OPTIONS),
      ...(!invalid && open ? { coverage: SemanticRuntimeAnswerCoverage.Open }
        : !invalid && this.truncated ? { coverage: SemanticRuntimeAnswerCoverage.Truncated } : {}),
    };
  }
}

/** Session-owned evidence, never a live checker or app. A cache miss is always a valid recomputation. */
export class RouterMigrationCache<T extends { readonly projectKey: string; readonly bytes: number } = RouterMigrationInventory> {
  private readonly entries = new Map<string, { inventory: T; proof: SemanticRuntimeAnalysisReceipt }>();

  read(key: string, receipt: SemanticRuntimeAnalysisReceiptBuilder): T | null {
    const cached = this.entries.get(key);
    if (cached == null) return null;
    if (receipt.tryObserveReceipt(cached.proof)) return cached.inventory;
    this.drop(key);
    return null;
  }

  publish(key: string, inventory: T, receipt: SemanticRuntimeAnalysisReceipt): void {
    this.drop(key);
    // At most two projects, 4 MiB of serialized entries each. Larger reviews remain fully pageable.
    if (inventory.bytes > migrationRetentionLimit) return;
    if (this.entries.size === 2) this.drop(this.entries.keys().next().value!);
    this.entries.set(key, { inventory, proof: receipt.fork() });
  }

  clear(projectKey?: string): void {
    for (const [key, entry] of this.entries) {
      if (projectKey == null || projectKey === entry.inventory.projectKey) this.drop(key);
    }
  }

  private drop(key: string): void {
    this.entries.get(key)?.proof.dispose();
    this.entries.delete(key);
  }
}
