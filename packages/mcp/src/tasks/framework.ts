import path from 'node:path';
import type {
  ManagedSemanticWorkspaceOperationContext,
  SemanticFrameworkObservation,
  SemanticFrameworkProfile,
  SemanticFrameworkSelection,
  SemanticRuntimeAnswer,
  SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { isFrameworkReviewPage, pageFrameworkReport } from '../framework-review.js';
import { oneLine } from '../router-migration.js';

interface FrameworkInput {
  readonly workspaceRoot: string;
  readonly compareTo?: SemanticFrameworkProfile;
  readonly filePath?: string;
  readonly page?: SemanticRuntimePageInput;
}

/** filePath disambiguates the project upstream, never filters its evidence.
 * Use the owner's comparison (including positive unchanged and unknown sites)
 * rather than reinterpreting a project-wide rule for every app it contains. */
export function frameworkTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: FrameworkInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, filePath, compareTo } = input;
  const answer = pageFrameworkReport(context.runtime.frameworkReport({
    projectKey, compareTo, inquiryProfile: 'mcp-orientation',
  }), input.page, { maxSize: 50, maxRowsJsonBytes: 12 * 1024 }, 'sites-first');
  const { value, page } = answer;
  if (!isFrameworkReviewPage(value) || page == null) return { answer, text: answer.summary };

  const { projectRoot, totals, changes, unchanged } = value;
  const cited = new Set([
    ...changes, ...unchanged, ...value.active.observations, ...(value.proposed?.observations ?? []),
  ].map(row => row.rule));
  // An unknown rule can suppress every observation. Keep those explanations
  // even when nothing on this page cites them.
  const select = (selection: SemanticFrameworkSelection) => ({
    ...selection,
    rules: selection.rules.filter(rule => rule.state === 'unknown' || cited.has(rule.id)),
  });
  const active = select(value.active);
  const proposed = value.proposed == null ? null : select(value.proposed);
  const targets = proposed == null && page.cursor == null ? value.targets : [];
  const nextCall = page.nextCursor == null ? null : {
    name: 'aurelia_framework',
    arguments: { workspaceRoot, filePath, projectKey, compareTo, page: { size: page.size || 10, cursor: page.nextCursor } },
  };
  const guidance = 'Rules shown: cited or unresolved. Check each importer. Unknown or absent observations do not verify compatibility. '
    + 'After saving, repeat without page.cursor. aurelia_check uses the active profile.';
  const relative = (file: string) => path.relative(workspaceRoot, file).split(path.sep).join('/');
  const site = (row: Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end' | 'rule'>) =>
    `${relative(row.filePath)}@${row.start}..${row.end} [${row.rule}]`;
  const pin = (selection: SemanticFrameworkSelection) =>
    selection.profile + (selection.revision == null ? '' : ' at ' + selection.revision);
  const lines = [
    `Saved projectKey=${projectKey} · ${projectRoot} · coverage=${answer.coverage}`,
    `Active: ${pin(active)}. ${active.summary}`,
    `Active totals: ${totals.activePackages} package edges, ${totals.activeObservations} observations, ${totals.activeUnknownRules} unknown rules.`,
  ];
  if (proposed != null) {
    lines.push(`Proposal only: ${pin(proposed)}. ${answer.summary}`,
      `Proposal totals: ${totals.proposedPackages} package edges, ${totals.proposedObservations} observations, ${totals.proposedUnknownRules} unknown rules.`);
  }
  lines.push(`Unknown observations: ${totals.unknownObservations}. Page: ${page.returnedRows}/${page.totalRows} evidence rows. `
    + 'Workspace-relative paths @ UTF-16 start..end (exclusive).');
  for (const row of changes) lines.push(`${row.kind} ${site(row)}: ${row.message}`);
  for (const row of unchanged) lines.push(`unchanged ${site(row)}: ${row.message}`);
  for (const [view, selection] of [['Active', active], ['Proposal', proposed]] as const) {
    if (selection == null) continue;
    for (const row of selection.observations) lines.push(`${view} ${row.state} ${site(row)}: ${row.message}`);
    for (const row of selection.packages) {
      lines.push(`${view} view, installed [${row.role}, ${row.kind}, ${row.mode ?? '?'}] ${relative(row.importer)} → ${row.specifier}`
        + ` (requested ${row.requested ?? '?'}) → ${row.name ?? '?'}@${row.version ?? '?'} [${row.status}${row.linked ? ', linked' : ''}] `
        + (row.manifest == null ? 'no manifest' : relative(row.manifest)));
    }
    for (const rule of selection.rules) {
      lines.push(`${view} project rule ${rule.id} [${rule.state}]: ${rule.explanation}`);
    }
  }
  if (targets.length) lines.push('Optional compareTo: ' + targets.map(target => target.profile).join(', '));
  lines.push(guidance);
  if (nextCall != null) lines.push('Next call: ' + JSON.stringify(nextCall));
  return {
    answer: { ...answer, value: { ...value, active, proposed, targets, guidance, nextCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
