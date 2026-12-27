import path from 'node:path';
import ts from 'typescript';
import type { ProjectBootFrame, WorkspaceBootFrame } from '../boot/frames.js';
import { hostPathExists, isHostPathWithin } from '../boot/host-files.js';
import { readSemanticProjectShape, SemanticProjectAnalysisKind } from '../boot/project-shape.js';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { SourceFileRole } from '../kernel/address.js';
import {
  type SemanticRuntimeProjectInputGeneration,
  SemanticRuntimeProjectInputRead,
  type SemanticRuntimeProjectInputReadScope,
} from '../kernel/project-input.js';
import { ProjectModuleResolver } from '../project-analysis/project-module-resolution.js';
import { readHtmlTemplateMetadata } from '../resources/html-template-metadata.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { SemanticRuntimeAnalysisReceiptBuilder } from './analysis-receipt.js';
import { readSemanticTemplateDocumentOwnership } from './app-topology.js';
import type { SemanticSourceReference } from './source-reference.js';

export type PeerRenameLimit = 'shared' | 'incomplete' | 'guarded-native' | 'checked'
  | { readonly scriptUse: SemanticSourceReference };

export interface PeerTemplateMember {
  readonly selectedMemberName: string;
  readonly targetSource: SemanticSourceReference;
  readonly observedTargetSources: readonly SemanticSourceReference[];
  readonly newName: string | null;
  readonly retainDormantListeners?: true;
}

/**
 * Authored membership answers who may edit a file, not who uses it. A sibling
 * can compile the same component under another config and supply different
 * values through its own templates. No single-app rename proves both uses.
 * A positive import is a reason to withhold a project-local edit, not a
 * reference row. Before yielding an otherwise unclaimed member to TypeScript,
 * the caller can inspect that peer for actual template uses of its declaration.
 */
export function peerRenameLimit(
  workspace: WorkspaceBootFrame,
  emission: AureliaAppWorldProjectEmission,
  sources: readonly (SemanticSourceReference | null)[],
  receipt: SemanticRuntimeAnalysisReceiptBuilder,
  inspect?: (projectKey: string) => PeerRenameLimit | null,
): PeerRenameLimit | null {
  const targets = new Set<string>();
  const add = (source: SemanticSourceReference | null) => {
    const file = semanticSourceReferenceHostPath(workspace.rootDir, source);
    if (file && emission.project.sourceOwnership.admissionForHostPath(file)) targets.add(canonicalTypeSystemPath(file));
  };
  for (const source of sources) add(source);
  if (!targets.size) return null;
  // A member's declaration need not occur in the component module. Link
  // its affected HTML back to every owner using the compiler's own join.
  for (const component of readSemanticTemplateDocumentOwnership(workspace.store, emission).components) {
    const file = semanticSourceReferenceHostPath(workspace.rootDir, component.templateSource);
    if (file && targets.has(canonicalTypeSystemPath(file))) add(component.targetDeclarationSource);
  }

  let review: PeerRenameLimit | null = null;
  for (const boot of workspace.projects) {
    if (boot.projectKey === emission.project.projectKey) continue;
    const project = boot.forInputGeneration(workspace.projectInputAuthority.capture(boot));
    // Extra module probes belong to this operation, never the sibling's next hover.
    const scope = project.inputGeneration.createReadScope('rename-consumers', 'operation');
    try {
      const limit = reachesRenameSource(project, scope, targets);
      if (!limit) continue;
      const { analysisKind } = project.inputGeneration.withReadScope(scope, () => readSemanticProjectShape(project));
      if (analysisKind !== SemanticProjectAnalysisKind.AppWorld
        && analysisKind !== SemanticProjectAnalysisKind.ResourceLibraryAuthoring) continue;
      if (limit === 'incomplete' || !inspect) return limit;
      const read = inspect(project.projectKey);
      // A possible destination is not an edit veto. A later project may
      // still have a real reference or be unable to prove coverage.
      if (read === 'shared' || read === 'incomplete') return read;
      if (read && (!review || review === 'checked' || (review === 'guarded-native' && typeof read === 'object'))) {
        review = read;
      }
    } finally {
      // Both a negative import search and a positive overlap belong to this
      // answer (and to any enclosing batch). No peer app is retained.
      receipt.observeProjectInputReads(project.readRegisteredInputs().filter(
        (read): read is SemanticRuntimeProjectInputRead => read instanceof SemanticRuntimeProjectInputRead,
      ));
      receipt.observeProjectInputReads(scope.readRegisteredInputs());
    }
  }
  return review;
}

function reachesRenameSource(
  project: ProjectBootFrame,
  scope: SemanticRuntimeProjectInputReadScope,
  targets: ReadonlySet<string>,
): 'shared' | 'incomplete' | null {
  const { host } = scope;
  const { compilerOptions } = project;
  const modules = new ProjectModuleResolver(
    project.rootDir, compilerOptions.options, host, file => compilerOptions.optionsForFile(file),
  );
  const pending = new Set<string>();
  for (const source of project.sourceFiles) {
    if (source.role === SourceFileRole.AppSource || source.role === SourceFileRole.Template) {
      pending.add(path.resolve(project.rootDir, source.path));
    }
  }
  if (project.sourceDiscovery?.truncated) return 'incomplete';
  if (!pending.size) return null;
  const physical = new Set([...targets].map(file => canonicalTypeSystemPath(host.realpath(file))));
  const visited = new Set<string>();
  for (const file of pending) {
    const key = canonicalTypeSystemPath(file);
    if (visited.has(key)) continue;
    visited.add(key);
    if (targets.has(key) || physical.has(canonicalTypeSystemPath(host.realpath(file)))) return 'shared';
    if (!isHostPathWithin(file, project.workspaceRootDir) || /[\\/]node_modules[\\/]/i.test(file)
      || !/\.(?:[cm]?[jt]sx?|html)$/i.test(file)) continue;
    const input = scope.readFileWithRevision(file);
    if (input == null) {
      if (hostPathExists(host, file)) return 'incomplete';
      continue;
    }
    for (const { specifier, mode, relative } of imports(project, modules, file, input)) {
      if (relative || (specifier.startsWith('.') && /\.html$/i.test(specifier))) {
        pending.add(path.resolve(path.dirname(file), specifier));
      } else {
        const resolution = modules.resolveModuleName(specifier, file, undefined, mode);
        const target = resolution.sourceLink?.physicalSourcePath ?? resolution.resolvedModule?.resolvedFileName;
        if (target) pending.add(path.resolve(target));
      }
    }
  }
  return null;
}

interface ImportEdge {
  readonly specifier: string;
  readonly mode?: ts.ResolutionMode;
  readonly relative?: boolean;
}

// Reuse syntax between prepare and rename, never a resolution result or
// permission. The operation must reobserve every source and module probe.
const syntax = new WeakMap<SemanticRuntimeProjectInputGeneration, Map<string, {
  revision: string; format: ts.ResolutionMode; edges: readonly ImportEdge[];
}>>();

function imports(
  project: ProjectBootFrame,
  modules: ProjectModuleResolver,
  file: string,
  input: { text: string; revision: string },
): readonly ImportEdge[] {
  const format = modules.getImpliedNodeFormatForFile(file);
  let files = syntax.get(project.inputGeneration);
  if (!files) {
    files = new Map();
    syntax.set(project.inputGeneration, files);
  }
  const cached = files.get(file);
  if (cached?.revision === input.revision && cached.format === format) return cached.edges;
  const edges: ImportEdge[] = [];
  if (/\.html$/i.test(file)) {
    for (const entry of readHtmlTemplateMetadata(input.text).imports) edges.push({ specifier: entry.specifier });
  } else {
    const source = ts.createSourceFile(file, input.text, {
      languageVersion: ts.ScriptTarget.Latest, impliedNodeFormat: format,
    }, true);
    for (const ref of source.referencedFiles) edges.push({ specifier: ref.fileName, relative: true });
    const visit = (node: ts.Node): void => {
      const name = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)
        ? node.moduleSpecifier
        : ts.isExternalModuleReference(node) ? node.expression
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
        : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) ? node.arguments[0]
        : null;
      if (name && ts.isStringLiteralLike(name)) {
        const mode = ts.getModeForUsageLocation(source, name, project.compilerOptions.optionsForFile(file));
        edges.push({ specifier: name.text, mode });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (/\.[cm]?jsx?$/i.test(file)) {
      for (const statement of source.statements) for (const tag of ts.getJSDocTags(statement)) visit(tag);
    }
  }
  files.set(file, { revision: input.revision, format, edges });
  return edges;
}
