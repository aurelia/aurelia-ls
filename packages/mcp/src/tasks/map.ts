import path from 'node:path';
import {
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  pageSemanticRuntimeRows,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAuthoredSourceOwner,
  type SemanticComponentFileOwnership,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageResult,
  type SemanticSourceFilesResult,
  type SemanticTemplateDocumentOwnershipResult,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';
import { invalidPage, mapCall, mapNext, type MapInput, type TaskResult } from './selection.js';

const policy = { maxSize: 12, maxRowsJsonBytes: 12 * 1024 };
const defaults = { inquiryProfile: 'mcp-orientation' } as const;

function file(root: string, name: string) {
  return path.relative(root, path.resolve(root, name)).split(path.sep).join('/');
}

function pageLines(page: SemanticRuntimePageResult, next: ReturnType<typeof mapNext>) {
  return [
    `Page: ${page.returnedRows} of ${page.totalRows} rows shown.${next ? ' More available.' : ''}`,
    ...(next ? ['Next call: ' + JSON.stringify(next)] : []),
  ];
}

async function files(context: Context, projectKey: string, input: MapInput): Promise<TaskResult> {
  const { workspaceRoot } = input;
  const answer = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.SourceFiles,
    page: { ...input.page, size: input.page?.size ?? 8 }, pagePolicy: policy,
  }) as SemanticRuntimeAnswer<SemanticSourceFilesResult>;
  const page = answer.page!;
  if (page.cursorProblem) return invalidPage(answer, page);
  // SourceFiles is project-relative; CLI and task paths are workspace-relative.
  const projectRoot = context.runtime.buildProfile({ projectKey, ...defaults }).value.projectRoot;
  const rows = answer.value.rows.map(({ path: projectPath, role, language }) => {
    const filePath = file(workspaceRoot, path.resolve(projectRoot, projectPath));
    return { filePath, role, language, mapCall: mapCall({ workspaceRoot, projectKey, filePath }) };
  });
  const nextCall = mapNext({ workspaceRoot, projectKey, view: 'files' }, page);
  const featuresCall = mapCall({ workspaceRoot, projectKey, view: 'features' });
  return {
    answer: { ...answer, value: { view: 'files', projectRoot, rows, nextCall, featuresCall } },
    text: [
      `Admitted sources in ${projectKey}. Paths are workspace-relative; admission does not prove template compilation.`,
      ...pageLines(page, nextCall),
      ...rows.map(row => `${row.filePath} [${row.role}, ${row.language}]`),
      'Map call: ' + JSON.stringify(rows[0]?.mapCall ?? featuresCall),
    ].map(oneLine).join('\n'),
  };
}

function componentRow(root: string, component: SemanticComponentFileOwnership) {
  const { className, elementName, templateSource, targetDeclarationSource, registrationSource } = component;
  return {
    kind: 'component' as const, className, elementName,
    template: file(root, templateSource.path!),
    declaration: targetDeclarationSource?.path ? file(root, targetDeclarationSource.path) : null,
    registration: registrationSource?.path ? file(root, registrationSource.path) : null,
  };
}

type Feature = ReturnType<typeof componentRow>;

function featureLine(row: Feature) {
  return `<${row.elementName}> ${row.className ?? '?'} · template ${row.template} · declaration ${row.declaration ?? '?'} · registration ${row.registration ?? '?'}`;
}

export async function mapTask(
  context: Context, projectKey: string, input: MapInput, owner?: SemanticAuthoredSourceOwner,
): Promise<TaskResult> {
  if (input.view === 'files') return files(context, projectKey, input);
  const { workspaceRoot, filePath, query } = input;
  const answer = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.TemplateDocumentOwnership, appRetention: 'retain-app',
  }) as SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult>;
  if (answer.result !== Result.Answered) return { answer, text: answer.summary };
  const features = answer.value.components.map(c => componentRow(workspaceRoot, c));
  const selectedFile = filePath ? canonicalTypeSystemPath(filePath) : null;
  const needle = query?.toLowerCase();
  const matches = features.filter(row =>
    (selectedFile == null || [row.template, row.declaration, row.registration].some(name =>
      name && canonicalTypeSystemPath(path.resolve(workspaceRoot, name)) === selectedFile))
    && (!needle || [row.elementName, row.className, row.template, row.declaration, row.registration]
      .some(value => value?.toLowerCase().includes(needle))));
  const scope = { workspaceRoot, projectKey, filePath, view: 'features' as const, query };
  const { rows, page } = pageSemanticRuntimeRows(matches, bindSemanticRuntimePageInput({
    ...input.page, size: input.page?.size ?? 8,
  }, {
    queryKey: JSON.stringify(scope), epochKey: answer.analysisBasis!.revision, orderingKey: 'map-features-v1',
  }, policy));
  if (page.cursorProblem) return invalidPage(answer, page);
  const nextCall = mapNext(scope, page);
  const filesCall = mapCall({ workspaceRoot, projectKey, view: 'files' });
  const checkCall = { name: 'aurelia_check', arguments: { workspaceRoot, projectKey, filePath } };
  const summary = `${projectKey}: ${matches.length} matching feature rows from ${features.length} in this saved project.`;
  const lines = [
    summary,
    ...(owner && filePath ? [`Owned source: ${file(workspaceRoot, filePath)} [${owner.role}].`] : []),
    'Workspace-relative sources. Template ownership alone does not establish compilation or rendering.',
    ...pageLines(page, nextCall),
    ...rows.map(featureLine),
    'Files call: ' + JSON.stringify(filesCall),
    'Check call: ' + JSON.stringify(checkCall),
  ];
  return {
    answer: { ...answer, summary, page, value: {
      view: 'features', projectRoot: answer.value.rootDir, filePath, role: owner?.role, query,
      totalFeatures: features.length, rows, nextCall, filesCall, checkCall,
    } },
    text: lines.map(oneLine).join('\n'),
  };
}
