import path from 'node:path';
import {
  AURELIA_PROJECT_CONFIGURATION_FILE_NAME,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticNativeProjectConfigurationRow,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';
import { taskWorkspace } from './scope.js';
import { invalidProjection, pageCall } from '../continuation.js';
import type { ProjectInput } from './selection.js';
import type { TaskResult } from './result.js';

const inquiryProfile = 'mcp-orientation' as const;

function state(row: SemanticNativeProjectConfigurationRow) {
  const { projectKey, projectRootDir, filePath, acceptedVersion, applicationState, frameworkProfile, diagnosticCount } = row;
  return { projectKey, projectRootDir, filePath, acceptedVersion, applicationState, frameworkProfile, diagnosticCount,
    appliedExcludedSourceRootDirs: row.appliedExcludedSourceRootDirs, unappliedSourceScope: row.unappliedSourceScope };
}

function status(row: SemanticNativeProjectConfigurationRow) {
  return `${row.applicationState} · effective frameworkProfile=${row.frameworkProfile} · ${row.diagnosticCount} configuration diagnostic(s)`
    + ` · applied authored-source exclusions: ${JSON.stringify(row.appliedExcludedSourceRootDirs)}`;
}

/** Configuration ownership is not source admission. Read the exact native
 * input before attempting to select or open a semantic app. */
export function configurationCheck(
  context: Context,
  input: ProjectInput & { readonly view?: string; readonly since?: string },
): TaskResult | undefined {
  const { workspaceRoot, filePath, page } = input;
  if (!filePath || path.basename(filePath).toLowerCase() !== AURELIA_PROJECT_CONFIGURATION_FILE_NAME) return;
  if (input.since != null || input.view === 'baseline') {
    throw new TypeError('Configuration diagnostics are separate from app baselines. Omit since and view, and recheck the file after saving.');
  }
  const sourceFilePaths = [filePath];
  const inventory = context.runtime.nativeProjectConfigurations({
    inquiryProfile, projectKey: input.projectKey, sourceFilePaths, page: { size: 2 },
  });
  const [owner] = inventory.value.rows;
  if (!owner || inventory.page?.totalRows !== 1) {
    const stale = page?.cursor != null;
    const summary = stale ? 'The previous configuration is no longer selected. Restart without a cursor.' : owner
      ? 'Multiple projects match this configuration. Select one projectKey.'
      : 'No matching native configuration. Check the workspace-relative path and projectKey.';
    const value = { view: 'configuration', filePath, nextCall: null };
    return {
      answer: stale ? invalidProjection(inventory, summary, value)
        : { ...inventory, summary, selection: owner ? Selection.Ambiguous : Selection.Absent,
          coverage: Coverage.NotApplicable, page: null, value },
      text: summary,
    };
  }
  const { projectKey } = owner;
  const result = context.runtime.projectConfigurationDiagnostics({
    inquiryProfile, projectKey, sourceFilePaths, page: { size: page?.size ?? 8, cursor: page?.cursor },
    pagePolicy: { maxSize: 20, maxRowsJsonBytes: 8 * 1024 },
  });
  if (result.result !== Result.Answered) {
    return { answer: { ...result, value: { projectKey, nextCall: null } }, text: oneLine(result.summary) };
  }
  const nextCall = pageCall('aurelia_check', {
    ...taskWorkspace(input), projectKey, filePath: owner.filePath, view: input.view,
  }, result.page, 8);
  const { rows } = result.value;
  const summary = `Configuration: ${status(owner)}. App and templates not checked.`;
  const relative = path.relative(workspaceRoot, owner.filePath).split(path.sep).join('/');
  const lines = [
    summary,
    `${projectKey} · ${relative} · accepted version: ${owner.acceptedVersion ?? 'none'}`,
    ...rows.map(({ source, severity, diagnosticKind, message }) =>
      `${relative}@${source.start}..${source.end} [${severity} ${diagnosticKind}] ${message}`),
    `Page: ${rows.length}/${owner.diagnosticCount}. Offsets are UTF-16, end exclusive.`,
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ];
  return {
    answer: { ...result, summary, selection: Selection.Exact,
      value: { view: 'configuration', ...state(owner), rows, nextCall } },
    text: lines.map(oneLine).join('\n'),
  };
}

export function selectedConfiguration(context: Context, projectKey: string) {
  return context.runtime.nativeProjectConfigurations({ inquiryProfile, projectKey, page: { size: 1 } }).value.rows[0];
}

/** A rejected setting can leave healthy app diagnostics and an unexpected
 * active profile. Keep the two authorities and their counts separate. */
export function withConfigurationNotice<T extends TaskResult>(
  owner: SemanticNativeProjectConfigurationRow | undefined, input: ProjectInput, result: T, unowned = false,
): T {
  if (!owner || result.answer.result !== Result.Answered) return result;
  const { projectKey } = owner;
  if (!owner.diagnosticCount && !(unowned && owner.appliedExcludedSourceRootDirs.length)) return result;
  const configurationCall = {
    name: 'aurelia_check', arguments: { ...taskWorkspace(input), projectKey, filePath: owner.filePath },
  };
  const summary = oneLine(`Separate ${AURELIA_PROJECT_CONFIGURATION_FILE_NAME}: ${status(owner)}.`);
  const notice = [
    summary,
    ...(owner.unappliedSourceScope
      ? ['The requested source scope did not fully apply. Check this file, correct the settings and save before retrying.']
      : []),
    oneLine('Configuration call: ' + JSON.stringify(configurationCall)),
  ];
  return {
    ...result,
    answer: { ...result.answer, value: { ...result.answer.value as object, configuration: state(owner), configurationCall } },
    text: (unowned ? [result.text, ...notice] : [...notice, result.text]).join('\n'),
  };
}
