import path from 'node:path';
import type {
  ManagedSemanticWorkspaceOperationContext,
  SemanticBuildProfile,
  SemanticBuildSource,
  SemanticFrameworkObservation,
  SemanticFrameworkSelection,
  SemanticRuntimeAnswer,
  SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { isFrameworkReviewPage, pageFrameworkReport } from '../framework-review.js';
import { oneLine } from '../router-migration.js';
import { taskWorkspace, type TaskWorkspace } from './scope.js';

interface FrameworkInput extends TaskWorkspace {
  readonly filePath?: string;
  readonly view?: SemanticBuildProfile['command'];
  readonly page?: SemanticRuntimePageInput;
}

export function validateFramework({ view, page }: FrameworkInput) {
  if (view && page) throw new TypeError('Omit page for a Vite build or serve profile.');
}

function buildText(profile: SemanticBuildProfile, relative: (file: string) => string): string {
  const { projectKey, projectRoot, configPath, source, providerModule, providerImport, options } = profile;
  const site = (at: SemanticBuildSource) => `${relative(at.filePath)}@${at.start}..${at.end}`;
  const lines = [
    profile.summary,
    `Saved projectKey=${projectKey} · ${projectRoot}`,
    `Default config: ${configPath ? relative(configPath) : 'none'} · status=${profile.status}`,
  ];
  if (source) lines.push(`Source: ${site(source)} (workspace-relative, UTF-16, end exclusive)`);
  if (providerModule) lines.push('Provider: ' + providerModule + (providerImport ? ' imported at ' + site(providerImport) : ''));
  if (options) {
    lines.push('Configured conventions: ' + (options.conventions ?? 'unresolved')
      + (profile.status === 'aot' ? ' · frameworkLinks requested: ' + (options.frameworkLinks ?? 'unresolved') : ''));
    const { runtimeTemplates, runtimeTemplateCount } = options;
    if (runtimeTemplates?.length) {
      lines.push(`Requested runtime templates (${runtimeTemplates.length} of ${runtimeTemplateCount ?? 'unknown'}): `
        + JSON.stringify(runtimeTemplates));
    }
  }
  for (const { severity, code, message, source: at } of profile.diagnostics) {
    lines.push(`[${severity} ${code}]${at ? ' ' + site(at) : ''}: ${message}`);
  }
  lines.push('Default Vite command only, not --config or preview. This read does not switch profiles or verify installation. '
    + 'Check the actual Vite run for compilation or fallback.');
  return lines.map(oneLine).join('\n');
}

/** filePath selects the project, never a config override or a package row filter. */
export function frameworkTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: FrameworkInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, filePath } = input;
  const relative = (file: string) => path.relative(workspaceRoot, file).split(path.sep).join('/');
  if (input.view) {
    const answer = context.runtime.buildProfile({ projectKey, command: input.view, inquiryProfile: 'mcp-orientation' });
    return { answer, text: buildText(answer.value, relative) };
  }
  const answer = pageFrameworkReport(context.runtime.frameworkReport({
    projectKey, inquiryProfile: 'mcp-orientation',
  }), input.page, { maxSize: 50, maxRowsJsonBytes: 12 * 1024 }, 'sites-first');
  const { value, page } = answer;
  if (!isFrameworkReviewPage(value) || page == null) return { answer, text: answer.summary };

  const { projectRoot, totals } = value;
  const cited = new Set(value.active.observations.map(row => row.rule));
  // An unknown rule can suppress every observation. Show it even when nothing cites it.
  const active = {
    ...value.active,
    rules: value.active.rules.filter(rule => rule.state === 'unknown' || cited.has(rule.id)),
  };
  const targets = page.cursor == null ? value.targets : [];
  const nextCall = page.nextCursor == null ? null : {
    name: 'aurelia_framework',
    arguments: { ...taskWorkspace(input), filePath, projectKey, page: { size: page.size || 10, cursor: page.nextCursor } },
  };
  const guidance = 'Rules shown: cited or unresolved. Check each importer. Unknown or absent observations do not verify compatibility. '
    + 'After saving, repeat without page.cursor. aurelia_check uses the active profile.';
  const site = (row: Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end' | 'rule'>) =>
    `${relative(row.filePath)}@${row.start}..${row.end} [${row.rule}]`;
  const pin = (selection: SemanticFrameworkSelection) =>
    selection.profile + (selection.revision == null ? '' : ' at ' + selection.revision);
  const lines = [
    `Saved projectKey=${projectKey} · ${projectRoot} · coverage=${answer.coverage}`,
    `Active: ${pin(active)}. ${active.summary}`,
    `Active totals: ${totals.activePackages} package edges, ${totals.activeObservations} observations, ${totals.activeUnknownRules} unknown rules.`,
  ];

  lines.push(`Unknown observations: ${totals.unknownObservations}. Page: ${page.returnedRows}/${page.totalRows} evidence rows. `
    + 'Workspace-relative paths @ UTF-16 start..end (exclusive).');
  for (const row of active.observations) lines.push(`Active ${row.state} ${site(row)}: ${row.message}`);
  for (const row of active.packages) {
    lines.push(`Installed [${row.role}, ${row.kind}, ${row.mode ?? '?'}] ${relative(row.importer)} → ${row.specifier}`
      + ` (requested ${row.requested ?? '?'}) → ${row.name ?? '?'}@${row.version ?? '?'} [${row.status}${row.linked ? ', linked' : ''}] `
      + (row.manifest == null ? 'no manifest' : relative(row.manifest)));
  }
  for (const rule of active.rules) {
    lines.push(`Active project rule ${rule.id} [${rule.state}]: ${rule.explanation}`);
  }
  if (targets.length) {
    lines.push('Use aurelia_migration with this projectKey and one compareTo target:',
      ...targets.map(({ profile, label }) => `  ${profile}: ${label}`));
  }
  lines.push(guidance);
  if (nextCall != null) lines.push('Next call: ' + JSON.stringify(nextCall));
  return {
    answer: { ...answer, value: { ...value, active, targets, guidance, nextCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
