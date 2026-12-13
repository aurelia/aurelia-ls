import {
  SEMANTIC_FRAMEWORK_TARGETS,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkObservation,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimePagePolicy,
} from '@aurelia-ls/semantic-runtime';

const targets = (['installed', ...SEMANTIC_FRAMEWORK_TARGETS] as const)
  .map(profile => ({ profile, label: semanticFrameworkProfileLabel(profile) }));

interface FrameworkReviewPage extends SemanticFrameworkReport {
  readonly view: 'framework';
  readonly targets: readonly { readonly profile: SemanticFrameworkProfile; readonly label: string }[];
  readonly totals: {
    readonly changes: number;
    readonly unchanged: number;
    readonly activePackages: number;
    readonly proposedPackages: number;
    readonly activeObservations: number;
    readonly proposedObservations: number;
    readonly unknownObservations: number;
    readonly activeUnknownRules: number;
    readonly proposedUnknownRules: number;
  };
  readonly guidance: string;
}

export type AureliaMcpFrameworkReview = FrameworkReviewPage
  | Pick<FrameworkReviewPage, 'view' | 'projectKey' | 'projectRoot'>;

function group<K extends string, T>(key: K, rows: readonly T[]) {
  return rows.map(row => ({ key, row }));
}

/** One window, not a row and byte budget per side. Keep the SR fields and
 * multiplicity, including unknown sites and each package's actual importer. */
export function pageFrameworkReport(
  answer: SemanticRuntimeAnswer<SemanticFrameworkReport>,
  request: SemanticRuntimePageInput | null | undefined,
  policy: SemanticRuntimePagePolicy,
  order: 'review' | 'sites-first' = 'review',
): SemanticRuntimeAnswer<AureliaMcpFrameworkReview> {
  const report = answer.value;
  const { active, proposed, projectKey, projectRoot, changes, unchanged } = report;
  const identity = { view: 'framework', projectKey, projectRoot } as const;
  if (answer.result !== SemanticRuntimeAnswerResult.Answered) return { ...answer, value: identity };
  if (answer.analysisBasis == null) throw new Error('Framework review is missing its source revision.');
  const observations = [
    ...group('activeObservation', active.observations),
    ...group('proposedObservation', proposed?.observations ?? []),
  ];
  const unknown = observations.filter(item => item.row.state === 'unknown');
  // An unresolved transform may produce no site at all. Count rule gaps
  // independently; never synthesize an active site from a proposed one.
  const activeUnknownRules = active.rules.filter(row => row.state === 'unknown').length;
  const proposedUnknownRules = proposed?.rules.filter(row => row.state === 'unknown').length ?? 0;
  // Without a comparison there are no change/unchanged rows. The site-first
  // projection still leads with authored evidence, even on large import graphs.
  const known = observations.filter(item => item.row.state !== 'unknown');
  const packages = group('activePackage', active.packages);
  const sitesFirst = order === 'sites-first' && proposed == null;
  const evidence = [
    ...group('change', changes),
    ...unknown,
    ...group('unchanged', unchanged),
    ...(sitesFirst ? known : packages),
    ...(sitesFirst ? packages : known),
    ...group('proposedPackage', proposed?.packages ?? []),
  ];
  // Keep the first read small: both the text and the structured response
  // contain every selected site, not just a three-row preview.
  const input = { size: request?.size ?? 10, cursor: request?.cursor };
  const { rows, page } = pageSemanticRuntimeRows(evidence, bindSemanticRuntimePageInput(input, {
    queryKey: JSON.stringify([order === 'review' ? 'framework' : 'framework-sites',
      answer.analysisBasis.semanticWorkspaceKey, projectRoot, projectKey, proposed?.profile]),
    epochKey: JSON.stringify([answer.analysisBasis.revision, report]),
    orderingKey: 'framework-review-v1',
  }, policy));
  if (page.cursorProblem != null) {
    return {
      ...answer,
      result: SemanticRuntimeAnswerResult.Invalid,
      selection: SemanticRuntimeAnswerSelection.NotApplicable,
      coverage: SemanticRuntimeAnswerCoverage.NotApplicable,
      summary: page.cursorProblem.message,
      page,
      value: identity,
    };
  }
  return {
    ...answer,
    page,
    value: {
      ...report,
      ...identity,
      targets,
      guidance: (activeUnknownRules + proposedUnknownRules > 0
        ? 'Unknown rules can leave sites unobserved. Check package resolution at the importer before acting on one-sided evidence. '
        : 'Check the intended behavior at each changed site. Unobserved behavior is not verified. ')
        + 'After saving, repeat without page.cursor and run aurelia_diagnostic_overview with the same workspace and projectKey. '
        + 'Diagnostics use the active profile, never a proposal.',
      totals: {
        changes: changes.length,
        unchanged: unchanged.length,
        activePackages: active.packages.length,
        proposedPackages: proposed?.packages.length ?? 0,
        activeObservations: active.observations.length,
        proposedObservations: proposed?.observations.length ?? 0,
        unknownObservations: unknown.length,
        activeUnknownRules,
        proposedUnknownRules,
      },
      active: {
        ...active,
        packages: rows.filter(item => item.key === 'activePackage').map(item => item.row),
        observations: rows.filter(item => item.key === 'activeObservation').map(item => item.row),
      },
      proposed: proposed == null ? null : {
        ...proposed,
        packages: rows.filter(item => item.key === 'proposedPackage').map(item => item.row),
        observations: rows.filter(item => item.key === 'proposedObservation').map(item => item.row),
      },
      changes: rows.filter(item => item.key === 'change').map(item => item.row),
      unchanged: rows.filter(item => item.key === 'unchanged').map(item => item.row),
    },
  };
}

function site(row: Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end' | 'rule'>) {
  return `${row.filePath}@${row.start}..${row.end} [${row.rule}]`;
}

export function isFrameworkReviewPage(value: unknown): value is FrameworkReviewPage {
  return value != null && typeof value === 'object' && 'view' in value && value.view === 'framework'
    && 'active' in value && 'targets' in value && Array.isArray(value.targets);
}

export function frameworkReviewText(value: FrameworkReviewPage, revision: string, first: boolean): string {
  const { projectRoot, projectKey, active, proposed, totals } = value;
  const selectors = { view: value.view, projectKey, compareTo: proposed?.profile };
  const lines = [
    `Saved root: ${projectRoot}; analysisBasis.revision=${revision}.`,
    `Selectors for this workspace: ${JSON.stringify(selectors)}`,
    `Active: ${active.profile}${active.revision == null ? '' : ' at ' + active.revision}.`
      + (proposed == null ? ' No comparison requested.' : ' ' + active.summary),
  ];
  if (proposed != null) {
    const revision = proposed.revision == null ? '' : ' at ' + proposed.revision;
    lines.push(`Proposed only: ${proposed.profile}${revision}. ${proposed.summary}`);
  }
  if (first) {
    lines.push('Available compareTo targets:');
    for (const { profile, label } of value.targets) lines.push(`compareTo=${profile} — ${label}`);
  }
  lines.push(`Active totals: package edges ${totals.activePackages}, observations ${totals.activeObservations}, unknown rules ${totals.activeUnknownRules}.`);
  if (proposed != null) {
    lines.push(`Proposed totals: package edges ${totals.proposedPackages}, observations ${totals.proposedObservations}, unknown rules ${totals.proposedUnknownRules}.`);
  }
  lines.push(`Unknown observations across views: ${totals.unknownObservations}. Locations use half-open UTF-16 offsets.`);
  const cited = new Set([
    ...value.changes, ...value.unchanged, ...active.observations, ...(proposed?.observations ?? []),
  ].map(row => row.rule));
  for (const row of value.changes) {
    lines.push(`${row.kind === 'changed' ? 'Changed' : row.kind === 'added' ? 'Added' : 'Removed'} ${site(row)}: ${row.message}`);
  }
  for (const row of value.unchanged) lines.push(`Unchanged ${site(row)}: ${row.message}`);
  const sharedPackages = proposed != null && JSON.stringify(active.packages) === JSON.stringify(proposed.packages);
  for (const [label, selection] of [['Active', active], ['Proposed', proposed]] as const) {
    if (selection == null) continue;
    if (selection.packages.length > 0 && (!sharedPackages || selection === active)) {
      lines.push(sharedPackages ? 'Installed packages (both views):' : `Installed packages (${label} view):`);
      for (const row of selection.packages) {
        lines.push(`[${row.role}, ${row.kind}, ${row.mode ?? 'unspecified'}] ${row.importer} → ${row.specifier} (requested ${row.requested ?? 'unknown'})`
          + ` → ${row.name ?? '?'}@${row.version ?? '?'} [${row.status}${row.linked ? ', linked' : ''}] ${row.manifest ?? 'no manifest'}`);
      }
    }
    for (const row of selection.observations) {
      lines.push(`${label} ${row.state} ${site(row)}: ${row.message}`);
    }
    for (const row of selection.rules) {
      if (first || cited.has(row.id)) lines.push(`${label} rule ${row.id} [${row.state}]: ${row.explanation}`);
    }
  }
  lines.push(value.guidance);
  return lines.join('\n');
}
