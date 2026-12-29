import path from 'node:path';
import {
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  pageSemanticRuntimeRows,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticComponentFileOwnership,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageResult,
  type SemanticSourceFilesResult,
  type SemanticSourceReference,
  type SemanticTemplateDocumentOwnershipResult,
  type SemanticTemplateFeatureSource,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';
import { invalidPage, mapCall, mapNext, type MapInput, type SelectedSource } from './selection.js';
import type { TaskResult } from './result.js';
import { mapSelectorBudget, taskWorkspace } from './scope.js';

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
    page: { ...input.page, size: input.page?.size ?? 8 }, pagePolicy: mapSelectorBudget(input, policy),
  }) as SemanticRuntimeAnswer<SemanticSourceFilesResult>;
  const page = answer.page!;
  if (page.cursorProblem) return invalidPage(answer, page);
  // SourceFiles is project-relative; CLI and task paths are workspace-relative.
  const projectRoot = context.projectRoot(projectKey);
  if (projectRoot == null) throw new Error('Source files have no admitted project root.');
  const rows = answer.value.rows.map(({ path: projectPath, role, language }) => {
    const filePath = file(workspaceRoot, path.resolve(projectRoot, projectPath));
    return { filePath, role, language, mapCall: mapCall({ ...taskWorkspace(input), projectKey, filePath }) };
  });
  const nextCall = mapNext({ ...taskWorkspace(input), projectKey, view: 'files' }, page);
  const featuresCall = mapCall({ ...taskWorkspace(input), projectKey, view: 'features' });
  return {
    answer: { ...answer, value: { view: 'files', projectRoot, rows, nextCall, featuresCall } },
    text: [
      `Admitted sources in ${projectKey}. Paths are workspace-relative; admission does not prove template compilation.`,
      ...pageLines(page, nextCall),
      ...rows.map(row => `${row.filePath} [${row.role}, ${row.language}]`),
      (rows.length > 1 ? 'Example map call: ' : 'Map call: ') + JSON.stringify(rows[0]?.mapCall ?? featuresCall),
    ].map(oneLine).join('\n'),
  };
}

// Definition, registration and template carriers are separate even when
// the same author file appears in two or all three roles.
function componentRow(root: string, component: SemanticComponentFileOwnership) {
  const { className, elementName, templateSource, targetDeclarationSource, registrationSource } = component;
  return {
    kind: 'component' as const, className, elementName,
    template: file(root, templateSource.path!),
    declaration: targetDeclarationSource?.path ? file(root, targetDeclarationSource.path) : null,
    registration: registrationSource?.path ? file(root, registrationSource.path) : null,
  };
}

function site(root: string, source: SemanticSourceReference | null) {
  return source?.path ? { filePath: file(root, source.path), start: source.start, end: source.end } : null;
}

type Component = ReturnType<typeof componentRow>;
type Site = ReturnType<typeof site>;
type Feature = Component | ({ component: Component | null; source: Site } & (
  | { kind: 'root' }
  | { kind: 'route'; id: string | null; paths: readonly string[]; closure: string; routeKind: string }
  | { kind: 'use'; lookup: string; consumer: Component | null; visibility: string | null; visibilitySource: Site }
));

function feature(root: string, item: SemanticTemplateFeatureSource, components: readonly Component[]): Feature {
  const component = item.componentIndex == null ? null : components[item.componentIndex]!;
  const source = site(root, item.source);
  switch (item.kind) {
    case 'root': return { kind: item.kind, source, component };
    case 'route': return {
      kind: item.kind, source, component, id: item.id, paths: item.paths, closure: item.closure, routeKind: item.routeKind,
    };
    case 'use': return {
      kind: item.kind, source, component, lookup: item.lookup, visibility: item.visibility,
      visibilitySource: site(root, item.visibilitySource),
      consumer: item.consumerIndex == null ? null : components[item.consumerIndex]!,
    };
  }
}

function featureFiles(row: Feature) {
  const target = row.kind === 'component' ? row : row.component;
  const paths = [target?.template, target?.declaration, target?.registration];
  if (row.kind !== 'component') paths.push(row.source?.filePath);
  if (row.kind === 'use') {
    paths.push(row.visibilitySource?.filePath, row.consumer?.template, row.consumer?.registration, row.consumer?.declaration);
  }
  return paths;
}

function matchesQuery(row: Feature, needle: string, fileNeedle: string) {
  const match = (s?: string | null) => s?.toLowerCase().includes(needle);
  const component = row.kind === 'component' ? row : row.component;
  if (match(component?.className) || match(component?.elementName)
    || featureFiles(row).some(name => name?.toLowerCase().includes(fileNeedle))) return true;
  if (row.kind === 'route') return match(row.id) || row.paths.some(match);
  return row.kind === 'use' && (match(row.lookup) || match(row.consumer?.elementName) || match(row.consumer?.className));
}

// Offer a single drill-down only when the whole selection, not just
// the displayed page, has one distinct related template.
function relatedTemplate(rows: readonly Feature[], here: string | undefined) {
  let target: string | undefined;
  for (const row of rows) {
    const template = row.kind === 'component' ? row.template : row.component?.template;
    if (!template || template === here) continue;
    if (target && target !== template) return null;
    target = template;
  }
  return target;
}

function componentText(component: Component | null): string {
  if (!component) return 'no matched template owner';
  const { elementName, className, declaration, registration, template } = component;
  const origin = declaration && declaration === registration
    ? 'declaration + registration ' + declaration
    : `declaration ${declaration ?? '?'} · registration ${registration ?? '?'}`;
  return `<${elementName}> ${className ?? '?'} · template ${template} · ${origin}`;
}

function at(source: Site): string {
  if (!source) return '?';
  return source.start == null || source.end == null ? source.filePath
    : `${source.filePath}@${source.start}..${source.end}`;
}

function featureLine(row: Feature) {
  switch (row.kind) {
    case 'component': return componentText(row);
    case 'root': return `App root at ${at(row.source)} → ${componentText(row.component)}`;
    case 'route': return `Route id=${JSON.stringify(row.id)} paths=${JSON.stringify(row.paths)}`
      + ` [${row.closure}] at ${at(row.source)} → ${componentText(row.component)}`;
    case 'use': return `Use <${row.lookup}> in ${row.consumer?.className ?? '?'} at ${at(row.source)}`
      + ` · visibility ${row.visibility ?? '?'} at ${at(row.visibilitySource)} → ${componentText(row.component)}`;
  }
}

// The runtime can admit one oversized first row to ensure progress. Keep
// exact file selectors, but don't echo a project's entire path-alias array
// or an arbitrarily large authored name. Search happens before abbreviation.
function preview(row: Feature) {
  let abbreviated = false;
  function label(name: string) {
    if (name.length <= 160) return name;
    abbreviated = true;
    return name.slice(0, 157).replace(/[\uD800-\uDBFF]$/u, '') + '...';
  }
  function owner(component: Component) {
    return { ...component, elementName: label(component.elementName),
      className: component.className == null ? null : label(component.className) };
  }
  const component = row.kind === 'component' || !row.component ? null : owner(row.component);
  const fields = row.kind === 'component' ? owner(row)
    : row.kind === 'root' ? { ...row, component }
    : row.kind === 'use' ? { ...row, component, lookup: label(row.lookup), consumer: row.consumer && owner(row.consumer) }
    : { ...row, component, id: row.id == null ? null : label(row.id), paths: row.paths.slice(0, 4).map(label),
        pathCount: row.paths.length };
  return { ...fields, abbreviated: abbreviated || (row.kind === 'route' && row.paths.length > 4) };
}

export async function mapTask(
  context: Context, projectKey: string, input: MapInput, source?: SelectedSource,
): Promise<TaskResult> {
  if (input.view === 'files') return files(context, projectKey, input);
  const owner = source?.owner;
  const { workspaceRoot, filePath, query } = input;
  const answer = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.TemplateDocumentOwnership, detail: 'handles', appRetention: 'retain-app',
  }) as SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult>;
  if (answer.result !== Result.Answered) return { answer: { ...answer, value: {} }, text: answer.summary };
  const components = answer.value.components.map(c => componentRow(workspaceRoot, c));
  const features = answer.value.features!.map(item => feature(workspaceRoot, item, components));
  const counts = { root: 0, route: 0, use: 0, component: components.length };
  for (const row of features) counts[row.kind]++;
  for (const row of components) features.push(row);
  const selectedFile = filePath ? canonicalTypeSystemPath(filePath) : null;
  const scoped = selectedFile == null ? features : features.filter(row => featureFiles(row).some(name =>
    name && canonicalTypeSystemPath(path.resolve(workspaceRoot, name)) === selectedFile));
  // Query is a filter, not an ownership request. Compare pasted paths in the
  // same workspace-relative form as the rows, without rewriting route IDs.
  const needle = query?.toLowerCase();
  const fileNeedle = query && (path.isAbsolute(query) ? file(workspaceRoot, query)
    : query.replaceAll('\\', '/').replace(/^\.\//u, '')).toLowerCase();
  const matches = needle ? scoped.filter(row => matchesQuery(row, needle, fileNeedle || needle)) : scoped;
  const scope = { ...taskWorkspace(input), projectKey, filePath, view: 'features' as const, query };
  const { rows: window, page } = pageSemanticRuntimeRows(matches, bindSemanticRuntimePageInput({
    ...input.page, size: input.page?.size ?? 8,
  }, {
    queryKey: JSON.stringify(scope), epochKey: answer.analysisBasis!.revision, orderingKey: 'map-features-v1',
  }, policy));
  if (page.cursorProblem) return invalidPage(answer, page);

  const rows = window.map(preview);
  const nextCall = mapNext(scope, page);
  const filesCall = mapCall({ ...taskWorkspace(input), projectKey, view: 'files' });
  const authored = filePath == null ? null : owner != null;
  const checkCall = authored === false ? null
    : { name: 'aurelia_check', arguments: { ...taskWorkspace(input), projectKey, filePath } };
  const target = relatedTemplate(matches, filePath && file(workspaceRoot, filePath));
  const templateCall = target ? mapCall({ ...taskWorkspace(input), projectKey, filePath: target }) : null;
  const absent = authored === false && scoped.length === 0;
  const ownersCall = absent ? mapCall({ ...taskWorkspace(input), filePath, view: 'projects' }) : null;
  const summary = absent ? 'No authored owner or matched feature in the selected project.'
    : `${projectKey}: ${matches.length} feature matches out of ${features.length} project rows.`;
  const lines = [
    summary,
    ...(filePath ? [owner ? `Owned file: ${file(workspaceRoot, filePath)} [${owner.role}].`
      : 'Not an authored file of this project. A dependency link does not grant check or edit scope.'] : []),
    ...(filePath && !scoped.length ? ['No linked feature for this file. Template checking is not established by file admission.'] : []),
    ...(query ? [`Feature filter: ${JSON.stringify(query)}.`] : []),
    `Project: ${counts.root} app roots, ${counts.route} applied routes, ${counts.component} template owners, ${counts.use} compiled element uses.`,
    ...rows.map(row => featureLine(row) + (row.abbreviated ? ' [Abbreviated; inspect the source.]' : '')),
    ...pageLines(page, nextCall),
    'Static evidence, not proof of rendering. Route paths are not full URLs. Workspace-relative @ spans: UTF-16, end exclusive.',
    ...(templateCall ? ['Related template call: ' + JSON.stringify(templateCall)] : []),
    ...(ownersCall ? ['Owners call: ' + JSON.stringify(ownersCall)] : []),
    'Files call: ' + JSON.stringify(filesCall),
    ...(checkCall ? [filePath ? 'Check scope: this file.' : 'Check scope: entire project, not just these matches.',
      'Check call: ' + JSON.stringify(checkCall)] : []),
  ];
  return {
    answer: { ...answer, summary, page, selection: absent ? Selection.Absent : answer.selection, value: {
      view: 'features', projectRoot: answer.value.rootDir, filePath, role: owner?.role, query,
      totalFeatures: features.length, counts, rows, authored, nextCall, filesCall, templateCall, ownersCall, checkCall,
    } },
    text: lines.map(oneLine).join('\n'),
  };
}
