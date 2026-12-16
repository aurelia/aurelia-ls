import {
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAuthoredSourceOwner,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimePageResult,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';

export interface ProjectInput {
  readonly workspaceRoot: string;
  readonly projectKey?: string;
  readonly filePath?: string;
}

export interface MapInput extends ProjectInput {
  readonly view?: 'projects' | 'features' | 'files';
  readonly query?: string;
  readonly page?: SemanticRuntimePageInput;
}

export interface TaskResult {
  readonly answer: SemanticRuntimeAnswer<unknown>;
  readonly text: string;
}

interface Selected {
  readonly projectKey: string;
  readonly owner?: SemanticAuthoredSourceOwner;
}

export function mapCall(args: MapInput) {
  return { name: 'aurelia_map', arguments: args };
}

export function mapNext(input: MapInput, page: SemanticRuntimePageResult) {
  return page.nextCursor == null ? null
    : mapCall({ ...input, page: { size: page.size || 8, cursor: page.nextCursor } });
}

export function invalidPage(basis: SemanticRuntimeAnswer<unknown>, page: SemanticRuntimePageResult): TaskResult {
  const summary = page.cursorProblem!.message;
  return {
    answer: {
      schemaVersion: basis.schemaVersion, analysisBasis: basis.analysisBasis,
      result: Result.Invalid, selection: Selection.NotApplicable, coverage: Coverage.NotApplicable,
      summary, page, value: { nextCall: null },
    },
    text: oneLine(`Invalid map page: ${summary}`),
  };
}

const choicePolicy = { maxSize: 12, maxRowsJsonBytes: 32 * 1024 };

/** A task page belongs to its own operation, never to the project picker. */
export function selectProject(context: Context, input: ProjectInput, task: string): Selected | TaskResult {
  const { projectKey, filePath, workspaceRoot } = input;
  const map: MapInput | undefined = task === 'aurelia_map' ? input : undefined;
  const browse = map?.view === 'projects';
  if (browse && (projectKey || map.query)) throw new TypeError('Omit projectKey and query when browsing projects.');
  if (map?.view === 'files' && (filePath || map.query)) {
    throw new TypeError('Use view=features to select a filePath or filter by query.');
  }
  if (projectKey && !filePath) return { projectKey };

  const pageInput = { size: map?.page?.size ?? choicePolicy.maxSize, cursor: browse ? map?.page?.cursor : undefined };
  // File admission is independent of candidate shape and template compilation.
  // Never scan app worlds or infer the owner from a path prefix.
  const source = filePath ? context.runtime.authoredSourceOwnership({
    sourceFilePath: filePath, inquiryProfile: 'mcp-orientation',
  }) : undefined;
  const owners = source?.value.owners;
  if (owners && !browse) {
    const owner = projectKey ? owners.find(row => row.projectKey === projectKey) : owners.length === 1 ? owners[0] : null;
    if (owner) return { projectKey: owner.projectKey, owner };
  }
  const projects = source ? undefined : context.runtime.summary({
    projectPage: pageInput, pagePolicy: choicePolicy, inquiryProfile: 'mcp-orientation',
  });
  // appCandidates is complete; projects is a page of a different collection.
  // Use candidates only for automatic selection, not for rendering the page.
  if (projects && !browse) {
    const [only] = projects.value.appCandidates;
    if (only && projects.value.appCandidates.length === 1) return { projectKey: only.projectKey };
    if (!only && projects.page?.totalRows === 1) {
      const row = projects.value.projects[0];
      if (row) return { projectKey: row.projectKey };
    }
  }

  const basis = source ?? projects!;
  const local = source && pageSemanticRuntimeRows(source.value.owners, bindSemanticRuntimePageInput(pageInput, {
    queryKey: JSON.stringify(['map-owners', workspaceRoot, filePath]),
    epochKey: source.analysisBasis!.revision,
    orderingKey: 'authored-source-owners',
  }, choicePolicy));
  const page = local?.page ?? projects!.page!;
  if (page.cursorProblem) return invalidPage(basis, page);
  const items = local
    ? local.rows.map(row => ({ projectKey: row.projectKey, rootDir: row.projectRootDir, role: row.role }))
    : projects!.value.projects.map(({ projectKey, rootDir, shapeKind, sourceFiles }) =>
      ({ projectKey, rootDir, shapeKind, sourceFiles }));
  const choices = items.map(row => ({
    ...row, mapCall: mapCall({ workspaceRoot, projectKey: row.projectKey, filePath, view: browse ? undefined : map?.view, query: map?.query }),
  }));
  const missing = !page.totalRows || projectKey != null;
  const nextCall = mapNext({ workspaceRoot, filePath, view: 'projects' }, page);
  const scope = filePath ? 'authored file owners' : 'workspace projects';
  const summary = browse ? `Browsing ${scope}.`
    : missing ? filePath ? 'No matching authored source owner. Check the workspace-relative file and project key.'
      : 'No projects found in this workspace.'
    : 'Choose a project. Retry with projectKey or a workspace-relative filePath.';
  const lines = [
    map ? summary : `${task} was not run. ${summary}`,
    `${page.returnedRows} of ${page.totalRows} ${scope} shown.`
      + (nextCall ? ' More available.' : '')
      + (projects ? ` App candidates: ${projects.value.appCandidates.length}.` : ''),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
    ...choices.map(({ mapCall, ...row }) => 'Project: ' + JSON.stringify(row)),
    ...(choices.length ? ['Map call: ' + JSON.stringify(choices[0]!.mapCall)] : []),
  ];
  return {
    answer: {
      schemaVersion: basis.schemaVersion, result: basis.result, analysisBasis: basis.analysisBasis,
      selection: browse ? Selection.NotApplicable : missing ? Selection.Absent : Selection.Ambiguous,
      coverage: browse ? basis.coverage : Coverage.NotApplicable, summary, page,
      value: {
        view: 'projects', choices, filePath, appCandidates: projects?.value.appCandidates.length,
        more: nextCall != null, nextCall,
      },
    },
    text: lines.map(oneLine).join('\n'),
  };
}
