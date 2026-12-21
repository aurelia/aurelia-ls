import {
  CANDIDATE_PROFILE,
  FREEZE_PROFILE,
  isFullPreview,
  SEMANTIC_FRAMEWORK_TARGETS,
  SemanticRuntimeAnswerResult,
  bindSemanticRuntimePageInput,
  frameworkInstallation,
  pageSemanticRuntimeRows,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkObservation,
  type SemanticFrameworkPackage,
  type SemanticFrameworkPlacement,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
  type SemanticFrameworkRule,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimePagePolicy,
} from '@aurelia-ls/semantic-runtime';
import { invalidProjection } from './continuation.js';
import type { AureliaMcpProjectConfigurationsInput } from './tool-contracts.js';

const targets = (['installed', ...SEMANTIC_FRAMEWORK_TARGETS] as const)
  .map(profile => ({ profile, label: semanticFrameworkProfileLabel(profile) }));

interface FrameworkReviewPage extends SemanticFrameworkReport {
  readonly view: 'framework' | 'packages' | 'rules';
  readonly packageName?: string;
  readonly installed: ReturnType<typeof frameworkInstallation>;
  readonly nextCall?: { name: string; arguments: AureliaMcpProjectConfigurationsInput } | null;
  readonly navigationCall?: { name: string; arguments: AureliaMcpProjectConfigurationsInput };
  readonly targets: readonly { readonly profile: SemanticFrameworkProfile; readonly label: string }[];
  readonly totals: {
    readonly changes: number;
    readonly unchanged: number;
    readonly activePackages: number;
    readonly runtimeEdges: number;
    readonly matchingEntries: number;
    readonly proposedPackages: number;
    readonly activeObservations: number;
    readonly proposedObservations: number;
    readonly unknownObservations: number;
    readonly activeUnknownRules: number;
    readonly activeRules: number;
    readonly proposedUnknownRules: number;
  };
  readonly guidance: string;
}

export type AureliaMcpFrameworkReview = FrameworkReviewPage
  | Pick<FrameworkReviewPage, 'view' | 'projectKey' | 'projectRoot'>;

function group<K extends string, T>(key: K, rows: readonly T[]) {
  return rows.map(row => ({ key, row }));
}

// Keep the default site-first report intact. A package investigation needs
// the suspect edges first, even when the project has thousands of sites.
function priority(row: SemanticFrameworkPackage) {
  if (row.candidateDifferences?.length || row.freezeDifferences?.length) return -1;
  if (row.build?.state === 'unrecognized' || row.build?.state === 'conflict') return 0;
  if (row.previewRequest || row.viteRemap || row.viteAliasRisk || ('tsRemap' in row && row.tsRemap) || row.status !== 'resolved'
    || row.build?.variantIssues?.length || row.declarationIssues?.length) return 1;
  if (row.kind === 'type') return 4;
  return row.build?.state === 'matched' ? 3 : 2;
}

function viteHint(command: SemanticFrameworkPackage['viteRemap'], kind: 'remap' | 'risk') {
  if (!command) return [];
  const scope = command === 'both' ? 'build and serve' : command;
  const views = command === 'both' ? 'view=build and view=serve' : 'view=' + command;
  const message = kind === 'remap'
    ? `Vite resolution (${scope}) may redirect this import. Check aliases, dedupe and preserveSymlinks against the module that actually loads.`
    : `An unresolved Vite alias (${scope}) could affect this import. Verify which module loads before editing.`;
  return [`  ${message} Inspect ${views} with the same workspace scope and projectKey only.`];
}

/** Short reading label only. Selectors and structured evidence keep the exact profile ID. */
export function profileName(profile: string) {
  return profile === CANDIDATE_PROFILE ? '2.0 candidate' : profile === FREEZE_PROFILE ? '2.0 preview' : profile;
}

export function packageEvidence(row: SemanticFrameworkPackage, file: (path: string) => string = path => path) {
  const { build, runtimeFile, resolvedFile, manifest } = row;
  const alternates = build?.variantFiles?.filter(name => !build.variantIssues?.includes(name));
  const previewOnly = build?.state === 'conflict' && build.matches.length > 0 && build.matches.every(isFullPreview);
  const status = [row.status, ...(row.linked ? ['linked'] : [])];
  // The issuer's reason names the affected files; don't repeat them or
  // turn a warning on an alternate entry into a selected-entry conflict.
  if (build?.variantIssues?.length) status.push('check other conditions');
  const request = row.previewRequest ? 'preview request; URL withheld' : 'requested ' + (row.requested ?? '?');
  return [
    `[${row.role}, ${row.kind}, ${row.mode ?? '?'}] ${file(row.importer)} → ${row.specifier} (${request})`
      + ` → ${row.name ?? '?'}@${row.version ?? '?'} [${status.join(', ')}] ${manifest ? file(manifest) : 'no manifest'}`,
    ...(resolvedFile ? ['  Resolved: ' + file(resolvedFile)] : []),
    ...('tsRemap' in row && row.tsRemap === true ? [
      '  TypeScript resolution points to different JS than bare package lookup. Check the compiler mapping and which entry runs.',
    ] : []),
    ...[CANDIDATE_PROFILE, FREEZE_PROFILE].flatMap(profile => {
      const differences = profile === CANDIDATE_PROFILE ? row.candidateDifferences : row.freezeDifferences;
      return differences?.length
        ? [`  Missing or different from ${profile} (relative to package.json): ` + differences.join(', ')] : [];
    }),
    ...(row.declarationIssues?.length ? [
      '  Declarations missing or different from the advertised release (relative to package.json): '
        + row.declarationIssues.join(', ') + '. Check the type selected at the importer, separately from JS.',
    ] : []),
    ...(row.kind === 'type' ? ['  Type only; not a runtime selection.'] : [
      '  JS candidate: ' + (runtimeFile ? file(runtimeFile) : 'unavailable'),
      ...viteHint(row.viteRemap, 'remap'),
      ...viteHint(row.viteAliasRisk, 'risk'),
      previewOnly ? '  JS entry evidence: ' + build.reason
        : build ? `  Build: ${build.state}${build.matches.length ? ' [' + build.matches.map(profileName).join(', ') + ']' : ''}. ${build.reason}`
        : '  No build evidence.',
      ...(alternates?.length ? ['  Other JS checked (relative to package.json): ' + alternates.join(', ')] : []),
    ]),
  ];
}

function packageGuidance(totalRows: number) {
  return (totalRows ? 'These are importer edges, not unique packages. Published and unreleased builds can share a JS entry. '
    : 'No matching edges observed. This does not establish that the package is absent. ')
    + 'Resolution and entry matches do not establish which modules actually run.';
}

export function previewGuidance({ active, installed }: Pick<FrameworkReviewPage, 'active' | 'installed'>) {
  if (isFullPreview(active.profile)) {
    return ` Selecting ${active.profile} does not verify the installed packages. Check dependencies and build conditions separately.`;
  }
  if (!installed.freezeEntries && !installed.candidateEntries) return '';
  const choices = [
    ...(installed.candidateEntries ? [CANDIDATE_PROFILE] : []),
    ...(installed.freezeEntries ? [FREEZE_PROFILE] : []),
  ];
  return ` File matches never select a profile. Check dependencies and build conditions before setting frameworkProfile to "${choices.join('" or "')}" in aurelia.project.json (version 2).`;
}

export function entrySummary({ installed, totals: { runtimeEdges, matchingEntries } }: FrameworkReviewPage) {
  if (installed.freezeEntries || installed.candidateEntries) {
    return `Selected JS: ${runtimeEdges} non-type edges; published matches: ${matchingEntries}. `
      + 'Differences from published files need not indicate a broken build. No execution verified.';
  }
  return runtimeEdges === 0 ? 'No non-type edges observed.'
    : `Selected JS agrees with the advertised release on ${matchingEntries}/${runtimeEdges} non-type edges. No execution verified.`;
}

export const matchingObservation = 'Unchanged means the observation agrees, not that the app works.';
const comparisonScope = 'Current saved source under two rule sets, not a comparison with an earlier install or edit. '
  + matchingObservation;

export function ruleExplanation(rule: SemanticFrameworkRule) {
  return rule.explanation + (rule.unverifiedTarget ? ' Verify rename ownership where compiler behavior differs.' : '');
}

export function renameNotice(row: Pick<SemanticFrameworkObservation, 'unverifiedTarget'>) {
  return row.unverifiedTarget ? ' [not verified for rename]' : '';
}

type PageOrder = 'review' | 'sites-first' | { view: 'packages'; packageName?: string } | { view: 'rules' };

function evidenceRows({ active, proposed, changes, unchanged }: SemanticFrameworkReport, order: PageOrder) {
  if (typeof order === 'object') {
    if (order.view === 'rules') {
      return group('activeRule', active.rules)
        .sort((a, b) => Number(b.row.state === 'unknown') - Number(a.row.state === 'unknown'));
    }
    return group('activePackage', active.packages)
      .filter(({ row }) => order.packageName == null || order.packageName === row.name || order.packageName === row.specifier)
      .sort((a, b) => priority(a.row) - priority(b.row));
  }
  const observations = [
    ...group('activeObservation', active.observations),
    ...group('proposedObservation', proposed?.observations ?? []),
  ];
  const known = observations.filter(item => item.row.state !== 'unknown');
  const packages = group('activePackage', active.packages);
  const sitesFirst = order === 'sites-first' && proposed == null;
  return [
    ...group('change', changes),
    ...observations.filter(item => item.row.state === 'unknown'),
    ...group('unchanged', unchanged),
    ...(sitesFirst ? known : packages),
    ...(sitesFirst ? packages : known),
    ...group('proposedPackage', proposed?.packages ?? []),
  ];
}

/** One window, not a row and byte budget per side. Keep the SR fields and
 * multiplicity, including unknown sites and each package's actual importer. */
export function pageFrameworkReport(
  answer: SemanticRuntimeAnswer<SemanticFrameworkReport>,
  request: SemanticRuntimePageInput | null | undefined,
  policy: SemanticRuntimePagePolicy,
  order: PageOrder = 'review',
): SemanticRuntimeAnswer<AureliaMcpFrameworkReview> {
  const report = answer.value;
  const { active, proposed, projectKey, projectRoot, changes, unchanged } = report;
  const filter = typeof order === 'object' ? order : null;
  const identity = { ...(filter ?? { view: 'framework' as const }), projectKey, projectRoot };
  if (answer.result !== SemanticRuntimeAnswerResult.Answered) return { ...answer, value: identity };
  if (answer.analysisBasis == null) throw new Error('Framework review is missing its source revision.');
  const unresolved = (rows: readonly { state: string }[]) => rows.reduce((n, row) => n + Number(row.state === 'unknown'), 0);
  // An unresolved transform may produce no site at all. Count rule gaps
  // independently; never synthesize an active site from a proposed one.
  const activeUnknownRules = unresolved(active.rules);
  const proposedUnknownRules = unresolved(proposed?.rules ?? []);
  const runtime = active.packages.filter(row => row.kind !== 'type');
  const installed = frameworkInstallation(active);
  const evidence = evidenceRows(report, order);
  // Keep the first read small: both the text and the structured response
  // contain every selected site, not just a three-row preview.
  const input = { size: request?.size ?? 10, cursor: request?.cursor };
  const { rows, page } = pageSemanticRuntimeRows<typeof evidence[number]>(evidence, bindSemanticRuntimePageInput(input, {
    queryKey: JSON.stringify([filter ?? (order === 'review' ? 'framework' : 'framework-sites'),
      answer.analysisBasis.semanticWorkspaceKey, projectRoot, projectKey, proposed?.profile]),
    epochKey: JSON.stringify([answer.analysisBasis.revision, report]),
    orderingKey: 'framework-review-v1',
  }, policy));
  if (page.cursorProblem != null) {
    return invalidProjection(answer, page.cursorProblem.message, identity, page);
  }
  return {
    ...answer,
    page,
    value: {
      ...report,
      ...identity,
      installed,
      targets: filter ? [] : targets,
      guidance: (filter?.view === 'rules' ? 'Project rule settings, unresolved first. A setting is not a verdict on a site. '
        + 'Omit view to list targets, then use aurelia_migration with an explicit compareTo to inspect actual observations.'
        : filter?.view === 'packages' ? packageGuidance(page.totalRows) : (activeUnknownRules + proposedUnknownRules > 0
        ? 'Unknown rules can leave sites unobserved. Check package resolution at the importer before acting on one-sided evidence. '
        : 'Check the intended behavior at each changed site. Unobserved behavior is not verified. ')
        + 'After saving, repeat without page.cursor and run aurelia_diagnostic_overview with the same workspace and projectKey. '
        + 'Diagnostics use the active profile, never a proposal.'
        + (proposed ? ' ' + comparisonScope : '')) + previewGuidance({ active, installed }),
      totals: {
        changes: changes.length,
        unchanged: unchanged.length,
        activePackages: active.packages.length,
        runtimeEdges: runtime.length,
        matchingEntries: runtime.filter(row => row.build?.state === 'matched').length,
        proposedPackages: proposed?.packages.length ?? 0,
        activeObservations: active.observations.length,
        proposedObservations: proposed?.observations.length ?? 0,
        unknownObservations: unresolved(active.observations) + unresolved(proposed?.observations ?? []),
        activeUnknownRules,
        activeRules: active.rules.length,
        proposedUnknownRules,
      },
      active: {
        ...active,
        rules: filter ? rows.filter(item => item.key === 'activeRule').map(item => item.row) : active.rules,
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

export function placementText(placement: SemanticFrameworkPlacement | undefined, file: (path: string) => string = path => path) {
  if (!placement) return '';
  return ` · placement ${placement.label} (${file(placement.filePath)}@${placement.start}..${placement.end})`;
}

function site(row: Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end' | 'rule' | 'placement'>) {
  return `${row.filePath}@${row.start}..${row.end} [${row.rule}]` + placementText(row.placement);
}

export function isFrameworkReviewPage(value: unknown): value is FrameworkReviewPage {
  return value != null && typeof value === 'object' && 'view' in value
    && (value.view === 'framework' || value.view === 'packages' || value.view === 'rules')
    && 'active' in value && 'targets' in value && Array.isArray(value.targets);
}

export function frameworkReviewText(value: FrameworkReviewPage, revision: string, first: boolean): string {
  const { projectRoot, projectKey, active, proposed, totals } = value;
  const selectors = { view: value.view, projectKey, compareTo: proposed?.profile, packageName: value.packageName };
  const lines = [
    `Saved root: ${projectRoot}; analysisBasis.revision=${revision}.`,
    `Selectors for this workspace: ${JSON.stringify(selectors)}`,
    'Project installation: ' + value.installed.summary,
    entrySummary(value),
    `Active: ${profileName(active.profile)}${active.revision == null ? '' : ' at ' + active.revision}.`
      + (proposed == null ? ' No comparison requested.' : ' ' + active.summary),
  ];
  if (proposed != null) {
    const revision = proposed.revision == null ? '' : ' at ' + proposed.revision;
    lines.push(`Proposed only: ${profileName(proposed.profile)}${revision}. ${proposed.summary}`, value.guidance);
  }
  if (value.navigationCall) {
    lines.push('Project navigation sites (separate inventory; do not add counts): ' + JSON.stringify(value.navigationCall));
  }
  if (first && value.targets.length) {
    lines.push('Available compareTo targets:');
    for (const { profile, label } of value.targets) lines.push(`compareTo=${profile} — ${label}`);
  }
  lines.push(`Active project totals: package edges ${totals.activePackages}, observations ${totals.activeObservations}, unknown rules ${totals.activeUnknownRules}.`);
  if (proposed != null) {
    lines.push(`Proposed totals: package edges ${totals.proposedPackages}, observations ${totals.proposedObservations}, unknown rules ${totals.proposedUnknownRules}.`);
  }
  lines.push(`Unknown observations across views: ${totals.unknownObservations}. Locations use half-open UTF-16 offsets.`);
  const cited = new Set([
    ...value.changes, ...value.unchanged, ...active.observations, ...(proposed?.observations ?? []),
  ].map(row => row.rule));
  for (const row of value.changes) {
    lines.push(`${row.kind === 'changed' ? 'Changed' : row.kind === 'added' ? 'Added' : 'Removed'}${renameNotice(row)} ${site(row)}: ${row.message}`);
  }
  for (const row of value.unchanged) lines.push(`Unchanged${renameNotice(row)} ${site(row)}: ${row.message}`);
  const sharedPackages = proposed != null && JSON.stringify(active.packages) === JSON.stringify(proposed.packages);
  for (const [label, selection] of [['Active', active], ['Proposed', proposed]] as const) {
    if (selection == null) continue;
    if (selection.packages.length > 0 && (!sharedPackages || selection === active)) {
      lines.push(sharedPackages ? 'Installed packages (both views):' : `Installed packages (${label} view):`);
      for (const row of selection.packages) lines.push(...packageEvidence(row));
    }
    for (const row of selection.observations) {
      lines.push(`${label} ${row.state}${renameNotice(row)} ${site(row)}: ${row.message}`);
      if (row.impact) lines.push('  Static comparison: ' + row.impact);
    }
    for (const row of selection.rules) {
      if (first || cited.has(row.id)) lines.push(`${label} rule ${row.id} [${row.state}]: ${ruleExplanation(row)}`);
    }
  }
  if (!proposed) lines.push(value.guidance);
  if (value.nextCall) lines.push('Next call: ' + JSON.stringify(value.nextCall));
  return lines.join('\n');
}
