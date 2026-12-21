import {
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAuthoredSourceOwner,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimePageResult,
} from '@aurelia-ls/semantic-runtime';
import { invalidProjection, pageCall } from '../continuation.js';
import type { TaskResult } from './result.js';
import { configurationCheck, selectedConfiguration, withConfigurationNotice } from './configuration.js';
import { oneLine } from '../router-migration.js';
import { mapSelectorBudget, taskWorkspace, type TaskWorkspace } from './scope.js';

export interface ProjectInput extends TaskWorkspace {
  readonly projectKey?: string;
  readonly filePath?: string;
  readonly page?: SemanticRuntimePageInput;
}

export interface MapInput extends ProjectInput {
  readonly view?: 'projects' | 'features' | 'files';
  readonly query?: string;
}

export interface SelectedSource {
  readonly owner: SemanticAuthoredSourceOwner;
  readonly admission: SemanticRuntimeAnswer<unknown>;
}

interface Selected {
  readonly projectKey: string;
  readonly source?: SelectedSource;
}

export function mapCall(args: MapInput) {
  return { name: 'aurelia_map', arguments: args };
}

export function mapNext(input: MapInput, page: SemanticRuntimePageResult) {
  return pageCall('aurelia_map', input, page, 8);
}

export function invalidPage(basis: SemanticRuntimeAnswer<unknown>, page: SemanticRuntimePageResult): TaskResult {
  const summary = page.cursorProblem!.message;
  return {
    answer: invalidProjection(basis, summary, { nextCall: null }, page),
    text: oneLine(`Invalid map page: ${summary}`),
  };
}

const choicePolicy = { maxSize: 12, maxRowsJsonBytes: 32 * 1024 };

export function validateMap({ view, projectKey, query, filePath }: MapInput) {
  if (view === 'projects' && (projectKey || query)) throw new TypeError('Omit projectKey and query when browsing projects.');
  if (view === 'files' && (filePath || query)) throw new TypeError('Use view=features to select a filePath or filter by query.');
}

/** A task page belongs to its own operation, never to the project picker. */
export function selectProject(context: Context, input: ProjectInput, task: string): Selected | TaskResult {
  const { projectKey, filePath, workspaceRoot } = input;
  if (task === 'aurelia_check') {
    const native = configurationCheck(context, input);
    if (native) return native;
  }
  // An issued project key can disappear between saves. Check the pinned
  // admission, not the current app candidate or one page of projects.
  const admitted = projectKey != null && context.hasProject(projectKey);
  // A migration can show evidence in a dependency the app doesn't
  // author. Both views validate that relationship themselves.
  if (admitted && (task === 'aurelia_migration' || !filePath)) return { projectKey };
  const map: MapInput | undefined = task === 'aurelia_map' ? input : undefined;
  const browse = map?.view === 'projects';

  const pageInput = { size: map?.page?.size ?? choicePolicy.maxSize, cursor: map?.page?.cursor };
  // File admission is independent of candidate shape and template compilation.
  // Never scan app worlds or infer the owner from a path prefix.
  const source = filePath ? context.runtime.authoredSourceOwnership({
    sourceFilePath: filePath, inquiryProfile: 'mcp-orientation',
  }) : undefined;
  if (source && !browse) {
    const { owners } = source.value;
    const owner = projectKey ? owners.find(row => row.projectKey === projectKey) : owners.length === 1 ? owners[0] : null;
    if (owner) return { projectKey: owner.projectKey, source: { owner, admission: source } };
    // A dependency can belong to another project or have no authored owner.
    // A named consumer must still prove an exact link before showing a match.
    if (map && admitted) return { projectKey };
  }
  const policy = mapSelectorBudget(input, choicePolicy);
  const projects = source ? undefined : context.runtime.summary({
    projectPage: pageInput, pagePolicy: policy, inquiryProfile: 'mcp-orientation',
  });
  // appCandidates is complete; projects is a page of a different collection.
  // Use candidates only for automatic selection, not for rendering the page.
  if (projects && !browse && projectKey == null) {
    const [only] = projects.value.appCandidates;
    if (only && projects.value.appCandidates.length === 1) return { projectKey: only.projectKey };
    if (!only && projects.page?.totalRows === 1 && !projects.page.cursorProblem) {
      // A zero-size feature/file request can still select a sole non-app
      // project. No project row was requested on its behalf.
      const [row] = projects.value.projects.length ? projects.value.projects
        : context.runtime.summary({ projectPage: { size: 1 }, inquiryProfile: 'mcp-orientation' }).value.projects;
      if (row) return { projectKey: row.projectKey };
    }
  }

  const basis = source ?? projects!;
  // Only the project browser issues a continuation into this picker.
  // Losing admission during an edit recheck is not a new successful
  // selection and must never return a replacement project or plan.
  if (!browse && input.page?.cursor != null) {
    const summary = 'The previous project or source owner is no longer selected. Discard the old result and restart without a cursor.';
    return {
      answer: invalidProjection(basis, summary, { nextCall: null }),
      text: summary,
    };
  }
  const local = source && pageSemanticRuntimeRows(source.value.owners, bindSemanticRuntimePageInput(pageInput, {
    queryKey: JSON.stringify(['map-owners', workspaceRoot, filePath]),
    epochKey: source.analysisBasis!.revision,
    orderingKey: 'authored-source-owners',
  }, policy));
  const page = local?.page ?? projects!.page!;
  if (page.cursorProblem) return invalidPage(basis, page);
  const items = local
    ? local.rows.map(row => ({ projectKey: row.projectKey, rootDir: row.projectRootDir, role: row.role }))
    : projects!.value.projects.map(({ projectKey, rootDir, shapeKind, sourceFiles }) =>
      ({ projectKey, rootDir, shapeKind, sourceFiles }));
  const choices = items.map(row => ({
    ...row, mapCall: mapCall({ ...taskWorkspace(input), projectKey: row.projectKey, filePath }),
  }));
  const missing = !page.totalRows || projectKey != null;
  const projectsCall = filePath && !page.totalRows ? mapCall({ ...taskWorkspace(input), view: 'projects' }) : null;
  const nextCall = mapNext({ ...taskWorkspace(input), filePath, view: 'projects' }, page);
  const scope = filePath ? 'authored file owners' : 'workspace projects';
  const comparing = task === 'aurelia_check' && 'since' in input && input.since != null;
  const choice = browse ? `Browsing ${scope}.`
    : missing ? filePath ? 'No matching authored source owner. Check the workspace-relative file and project key.'
      : page.totalRows ? 'No matching project key. Choose a current project.'
        : 'No projects found in this workspace.'
    : filePath ? 'Several projects own this file. Match the root and retry with its projectKey.'
      : 'Choose a project. Retry with projectKey or a workspace-relative filePath.';
  const summary = comparing ? 'No comparison. ' + choice : choice;
  const lines = [
    map ? summary : `${task} was not run. ${summary}`,
    `${page.returnedRows} of ${page.totalRows} ${scope} shown.`
      + (nextCall ? ' More available.' : '')
      + (projects ? ` App candidates: ${projects.value.appCandidates.length}.` : ''),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
    ...items.map(row => 'Project: ' + JSON.stringify(row)),
    ...(choices.length ? [(choices.length === 1 ? 'Map call: ' : 'Example map call: ') + JSON.stringify(choices[0]!.mapCall)] : []),
    ...(projectsCall ? [
      ...(task === 'aurelia_check' ? ['Check the project root and authored-source exclusions before treating this as a repair.']
        : ['To inspect a dependency, retry map with filePath and the consuming projectKey.']),
      'Projects call: ' + JSON.stringify(projectsCall),
    ] : []),
  ];
  const result = {
    answer: {
      schemaVersion: basis.schemaVersion, result: basis.result, analysisBasis: basis.analysisBasis,
      selection: browse ? Selection.NotApplicable : missing ? Selection.Absent : Selection.Ambiguous,
      coverage: browse ? basis.coverage : Coverage.NotApplicable, summary, page,
      value: {
        view: 'projects', choices, filePath, appCandidates: projects?.value.appCandidates.length,
        more: nextCall != null, nextCall, projectsCall,
        ...(comparing ? { comparison: 'unavailable', reason: choice } : {}),
      },
    },
    text: lines.map(oneLine).join('\n'),
  };
  // Only an explicit, still-admitted project can explain its own settings.
  // Never infer an owner or silently substitute a different project.
  return task === 'aurelia_check' && admitted && projectKey && filePath && !page.totalRows
    ? withConfigurationNotice(selectedConfiguration(context, projectKey), input, result, true) : result;
}
