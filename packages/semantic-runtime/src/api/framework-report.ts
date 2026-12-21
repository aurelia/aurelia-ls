import type {
  SemanticFrameworkObservation,
  SemanticFrameworkProfile,
  SemanticFrameworkRule,
  SemanticFrameworkSelection,
} from '../framework/versions.js';
import type { SemanticRuntimeInquiryProfile } from '../telemetry/inquiry-profile.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

export interface SemanticFrameworkReportRequest {
  readonly projectKey: string;
  /** Omit to inspect only the active interpretation. "installed" can compare back from a configured preview. */
  readonly compareTo?: SemanticFrameworkProfile | null;
  readonly inquiryProfile?: SemanticRuntimeInquiryProfile | null;
  readonly signal?: AbortSignal;
}

/** A difference in observed behavior at one absolute, half-open UTF-16 source range. */
export interface SemanticFrameworkChange {
  readonly placement?: SemanticFrameworkObservation['placement'];
  /** Edit uncertainty of the active reading, not the proposed interpretation. */
  readonly unverifiedTarget?: true;
  readonly rule: string;
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly before: string | null;
  readonly after: string | null;
  readonly message: string;
}

/** Both selections describe the same installed inputs. Neither selection authorizes a build or a migration. */
export interface SemanticFrameworkReport {
  readonly projectKey: string;
  readonly projectRoot: string;
  readonly active: SemanticFrameworkSelection;
  readonly proposed: SemanticFrameworkSelection | null;
  readonly changes: readonly SemanticFrameworkChange[];
  /** Active observations matched to a known equal value at the same site. Empty without a comparison. */
  readonly unchanged: readonly SemanticFrameworkObservation[];
  readonly summary: string;
}

// The author-facing rows are deliberately self-contained. In the retained
// answer use a fixed schema once rather than repeating the same keys for
// every rule. Keep every explanation and qualification, and keep large
// apps subject to the normal bounded answer policy.
type RuleRow = readonly [
  id: string, state: SemanticFrameworkRule['state'], basis: SemanticFrameworkRule['basis'],
  explanation: string, unverifiedTarget: SemanticFrameworkRule['unverifiedTarget'],
];
type ClaimSelection = Omit<SemanticFrameworkSelection, 'rules'> & { readonly rules: readonly RuleRow[] };

function storeSelection(selection: SemanticFrameworkSelection): ClaimSelection {
  const rules = selection.rules.map(({ id, state, basis, explanation, unverifiedTarget }): RuleRow =>
    [id, state, basis, explanation, unverifiedTarget]);
  return { ...selection, rules };
}

export function storeFrameworkReport(report: SemanticFrameworkReport) {
  const active = storeSelection(report.active);
  const proposed = !report.proposed ? null : report.proposed === report.active ? active : storeSelection(report.proposed);
  return { ...report, active, proposed };
}

function readSelection(selection: ClaimSelection): SemanticFrameworkSelection {
  const rules = selection.rules.map(([id, state, basis, explanation, unverifiedTarget]) => ({
    id, state, ...(basis ? { basis } : {}), explanation, ...(unverifiedTarget ? { unverifiedTarget } : {}),
  }));
  return { ...selection, rules };
}

export function readFrameworkReport(stored: ReturnType<typeof storeFrameworkReport>): SemanticFrameworkReport {
  const report = structuredClone(stored);
  const active = readSelection(report.active);
  const proposed = !report.proposed ? null : report.proposed === report.active ? active : readSelection(report.proposed);
  return { ...report, active, proposed };
}

/** Use one identity for comparison, aggregation and the public row ID.
 * Keep the original grouping for observations without a proved placement. */
export function frameworkObservationKey(
  { rule, filePath, start, end, placement }: Pick<SemanticFrameworkObservation, 'rule' | 'filePath' | 'start' | 'end' | 'placement'>,
  canonicalFile = canonicalTypeSystemPath(filePath),
): string {
  const key = [rule, canonicalFile, start, end];
  if (placement) key.push(placement.key);
  return JSON.stringify(key);
}

export function frameworkSelectionIsOpen(selection: SemanticFrameworkSelection): boolean {
  return selection.observations.some(observation => observation.state === 'unknown')
    || selection.rules.some(rule => rule.state === 'unknown')
    || selection.packages.some(edge => edge.declarationIssues?.length || edge.freezeDifferences?.length || edge.candidateDifferences?.length)
    || selection.packages.some(edge => edge.status !== 'resolved' || edge.kind !== 'type' && (edge.previewRequest || edge.viteRemap || edge.viteAliasRisk
      || edge.build?.state === 'unavailable'
      || edge.build?.state === 'unrecognized' || edge.build?.state === 'conflict' || edge.build?.variantIssues?.length));
}

export function projectFrameworkReport(
  projectKey: string,
  projectRoot: string,
  active: SemanticFrameworkSelection,
  proposed: SemanticFrameworkSelection | null,
): SemanticFrameworkReport {
  const { changes, unchanged } = proposed == null
    ? { changes: [], unchanged: [] }
    : compareFrameworkObservations(active, proposed);
  const summary = proposed == null
    ? active.summary
    : `${active.label} → ${proposed.label}: ${changes.length} observed difference(s), ${unchanged.length} unchanged. `
      + 'Comparison only; unknown or unobserved behavior is not proof of compatibility.';
  return { projectKey, projectRoot, active, proposed, changes, unchanged, summary };
}

interface ObservationSite {
  readonly before: SemanticFrameworkObservation[];
  readonly after: SemanticFrameworkObservation[];
}

/**
 * Handles and renderer order are local to an interpretation. Match by rule and authored site, then
 * subtract equal semantic values as a multiset: neither equal spelling nor changed wording is a delta.
 * A site can be reached in multiple contexts. Never invent a pairing between ambiguous residuals.
 */
function compareFrameworkObservations(
  active: SemanticFrameworkSelection,
  proposed: SemanticFrameworkSelection,
): Pick<SemanticFrameworkReport, 'changes' | 'unchanged'> {
  const sites = new Map<string, ObservationSite>();
  const add = (side: keyof ObservationSite, observation: SemanticFrameworkObservation): void => {
    const key = frameworkObservationKey(observation);
    let site = sites.get(key);
    if (site == null) {
      site = { before: [], after: [] };
      sites.set(key, site);
    }
    site[side].push(observation);
  };
  for (const observation of active.observations) add('before', observation);
  for (const observation of proposed.observations) add('after', observation);
  const changes: SemanticFrameworkChange[] = [];
  const unchanged: SemanticFrameworkObservation[] = [];
  for (const { before, after } of sites.values()) {
    // Unknowns remain in the per-side evidence. In particular a lost proof is not a lost binding.
    if (before.some(row => row.state === 'unknown') || after.some(row => row.state === 'unknown')) continue;
    const remaining = new Map<string, SemanticFrameworkObservation[]>();
    for (const row of before) {
      const group = remaining.get(row.value);
      if (group == null) remaining.set(row.value, [row]);
      else group.push(row);
    }
    const added = after.filter(row => {
      const match = remaining.get(row.value)?.pop();
      if (match == null) return true;
      unchanged.push(match);
      return false;
    });
    const removed = Array.from(remaining.values()).flat();
    if (removed.length === 1 && added.length === 1) {
      changes.push(change(removed[0]!, added[0]!));
    } else {
      // Absence on an unmodelled side is a loss of proof, not an observed loss of behavior.
      // Keep that side's rule explanation and the known site in the report without claiming a difference.
      for (const row of removed) if (knowsRule(proposed, row.rule)) changes.push(change(row, null));
      for (const row of added) if (knowsRule(active, row.rule)) changes.push(change(null, row));
    }
  }
  changes.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.start - b.start
    || a.end - b.end || a.rule.localeCompare(b.rule)
    || (a.placement?.key ?? '').localeCompare(b.placement?.key ?? '') || a.kind.localeCompare(b.kind));
  return { changes, unchanged };
}

function knowsRule(selection: SemanticFrameworkSelection, id: string): boolean {
  return selection.rules.some(rule => rule.id === id && rule.state !== 'unknown');
}

function change(before: SemanticFrameworkObservation | null, after: SemanticFrameworkObservation | null): SemanticFrameworkChange {
  const { rule, filePath, start, end, placement } = (before ?? after)!;
  return {
    rule, filePath, start, end, ...(placement ? { placement } : {}),
    ...(before?.unverifiedTarget ? { unverifiedTarget: true } : {}),
    kind: before == null ? 'added' : after == null ? 'removed' : 'changed',
    before: before?.message ?? null,
    after: after?.message ?? null,
    message: before == null ? `Only observed in the comparison: ${after!.message}`
      : after == null ? `Only observed in the active profile: ${before.message}`
      : `${before.message} → ${after.message}`,
  };
}
