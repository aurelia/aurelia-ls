import { createHash } from 'node:crypto';
import path from 'node:path';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  frameworkRevision, isRouterRedesignProfile, semanticFrameworkProfileLabel,
  type SemanticFrameworkProfile, type SemanticRouterMigrationTarget,
} from '../framework/versions.js';
import { SourceFileRole, SourceLanguage } from '../kernel/address.js';
import type { RouterMigrationSiteEvidence } from '../router/migration.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  answer, assertSemanticRuntimePageInput, bindSemanticRuntimePageInput, COMPLETE_COLLECTION_ANSWER_OPTIONS,
  NON_APPLICABLE_ANSWER_OPTIONS, pageProjectedRows, pageRows,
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
import { groupMigrationSites, projectMigrationSite, type MigrationSiteGroup } from './router-migration-sites.js';

const order = 'router-migration:source-placement:1';
const siteOrder = 'router-migration:source-site:1';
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
  if (!projectKey || !isRouterRedesignProfile(target)) throw new Error('Router migration requires an explicit projectKey and pinned redesign-2595 target.');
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
  const discoveryLimit = sourceDiscovery?.truncated === true
    ? 'Source discovery stopped' + (sourceDiscovery.maxFiles == null ? ' early.' : ` at maxFiles=${sourceDiscovery.maxFiles}.`)
    : null;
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

function count(rows: readonly SemanticRouterMigrationEntry[]): SemanticRouterMigrationCounts {
  const sites = new Set<string>();
  const statuses = { changed: 0, unchanged: 0, unknown: 0, notOurs: 0, gap: 0 };
  const sitesByStatus = { ...statuses };
  const seen = new Set<string>();
  const kinds = { template: 0, imperative: 0, guard: 0 };
  for (const { status, kind, siteId } of rows) {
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
  readonly bytes: number;
  private readonly rows: readonly SemanticRouterMigrationEntry[];
  private readonly manualChecks: readonly string[];
  private readonly siteEvidence = new Map<string, RouterMigrationSiteEvidence>();
  private sites?: readonly MigrationSiteGroup[];
  private readonly abbreviatedOwners = new Map<string, string>();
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
    let bytes = 0;
    this.rows = ordered.map(({ row, site }, i) => {
      signal?.throwIfAborted();
      const entry = {
        ...boundEvidence(row),
        id: digest(`${this.revision}:row:${i}`),
        siteId: digest(`${this.revision}:site:${site}`),
      };
      if (row.owner != null && row.owner.length > ownerLimit) {
        this.abbreviatedOwners.set(entry.id, digest(JSON.stringify(row.owner)));
      }
      bytes += Buffer.byteLength(JSON.stringify(entry));
      const facts = evidence?.get(row);
      if (facts) {
        this.siteEvidence.set(entry.id, facts);
        bytes += Buffer.byteLength(JSON.stringify(facts));
      }
      return entry;
    });
    this.bytes = bytes;
    this.totals = count(this.rows);
    const abbreviated = this.rows.some(row => row.omissions.length > 0);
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

  private select(request: SemanticRouterMigrationRequest, authoredSource: boolean) {
    const { source, status, kind, owner, rowId, siteId, signal } = request;
    const file = source == null ? null : canonicalTypeSystemPath(source.filePath);
    if (!authoredSource && !this.rows.some(row => canonicalTypeSystemPath(row.source.filePath) === file)) {
      throw new Error('Router migration source must belong to the selected project or an observed dependency.');
    }
    const offset = source?.offset;
    const ownerKey = owner != null && owner.length > ownerLimit ? digest(JSON.stringify(owner)) : null;
    let foundRow = rowId == null;
    let foundSite = siteId == null;
    const unfiltered = rowId == null && siteId == null && status == null && kind == null && owner == null && file == null;
    const selected = unfiltered ? this.rows : this.rows.filter(row => {
      signal?.throwIfAborted();
      if (row.id === rowId) foundRow = true;
      if (row.siteId === siteId) foundSite = true;
      return (rowId == null || row.id === rowId) && (siteId == null || row.siteId === siteId)
        && (status == null || row.status === status) && (kind == null || row.kind === kind)
        && (owner == null || (ownerKey == null
          ? row.owner === owner && !this.abbreviatedOwners.has(row.id)
          : this.abbreviatedOwners.get(row.id) === ownerKey))
        && (file == null || canonicalTypeSystemPath(row.source.filePath) === file)
        && (offset == null || (row.source.start <= offset && offset < row.source.end));
    });
    const selectionProblem = !foundRow ? 'row-not-found' : !foundSite ? 'site-not-found' : null;
    return { selected, unfiltered, selectionProblem } as const;
  }

  page(
    request: SemanticRouterMigrationRequest,
    queryKey: string,
    authoredSource = true,
  ): SemanticRuntimeAnswer<SemanticRouterMigrationResult> {
    const target = this.target;
    const { selected, unfiltered, selectionProblem } = this.select(request, authoredSource);
    const { page, rows } = pageRows(selected, bindSemanticRuntimePageInput(request.page, {
      queryKey, epochKey: this.revision, orderingKey: order,
    }, {
      maxSize: Math.min(request.pagePolicy?.maxSize ?? 200, 200),
      maxRowsJsonBytes: Math.min(request.pagePolicy?.maxRowsJsonBytes ?? 256 * 1024, 256 * 1024),
    }));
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
      totals, selected: unfiltered ? totals : count(selected), pageCounts: count(rows), rows, selectionProblem,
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
    const { selected, unfiltered, selectionProblem } = this.select(request, authoredSource);
    const sites = this.sites ??= groupMigrationSites(this.rows, this.siteEvidence, signal);
    const matches = unfiltered ? null : new Set(selected);
    const groups = matches == null ? sites : sites.filter(group => {
      signal?.throwIfAborted();
      return group.all.some(row => matches.has(row));
    });
    const onPage = (group: MigrationSiteGroup) => matches == null ? group.all : group.all.filter(row => matches.has(row));
    const { page, rows } = pageProjectedRows(groups, bindSemanticRuntimePageInput(request.page, {
      queryKey, epochKey: this.revision, orderingKey: siteOrder,
    }, {
      maxSize: Math.min(request.pagePolicy?.maxSize ?? 200, 200),
      maxRowsJsonBytes: Math.min(request.pagePolicy?.maxRowsJsonBytes ?? 256 * 1024, 256 * 1024),
    }), group => {
      signal?.throwIfAborted();
      return projectMigrationSite(group, onPage(group), count);
    }, { unboundCursorBasis: () => this.revision });
    const shown = new Set(rows.map(row => row.siteId));
    const pageRows = groups.filter(group => shown.has(group.all[0]!.siteId)).flatMap(group => onPage(group));
    const totals = this.totals;
    const selection = unfiltered ? totals : count(selected);
    const invalid = selectionProblem != null || page.cursorProblem != null;
    const summary = page.cursorProblem?.message ?? (selectionProblem != null
      ? 'This site is not part of the current review. Restart without an identifier or cursor.'
      : `${semanticFrameworkProfileLabel(this.activeProfile)} → ${semanticFrameworkProfileLabel(this.target)}: `
        + `${totals.sites} site(s), ${totals.rows} placement(s); ${totals.sitesByStatus.changed} site(s) with changed placements. `
        + `Showing ${rows.length} of ${selection.sites} selected site(s).${this.sourceSummary}`);
    const value: SemanticRouterMigrationSitesResult = {
      projectKey: this.projectKey, projectRoot: this.projectRoot, activeProfile: this.activeProfile,
      target: this.target, targetRevision: frameworkRevision(this.target)!, revision: this.revision,
      inventoryBasisRevision: this.basisRevision, totals, selected: selection, pageCounts: count(pageRows),
      rows, selectionProblem, manualChecks: invalid ? [] : this.manualChecks, summary,
    };
    return answer(invalid ? SemanticRuntimeAnswerResult.Invalid : SemanticRuntimeAnswerResult.Answered, summary, value,
      { ...this.coverage(invalid), page });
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
    if (inventory.bytes > 4 * 1024 * 1024) return;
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
