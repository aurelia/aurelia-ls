import ts from 'typescript';

import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerLocalSymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { AppFrameworkContexts } from './app-framework.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { FREEZE_PROFILE, type SemanticFrameworkPackage, type SemanticFrameworkProfile, type SemanticFrameworkSelection } from './versions.js';

type Service = '@aurelia/kernel' | '@aurelia/runtime';

export function implementationContradicted(edge: SemanticFrameworkPackage): boolean {
  return edge.viteRemap != null || edge.tsRemap || edge.previewRequest === true || edge.status === 'mismatch'
    || edge.build?.state === 'conflict' || edge.build?.state === 'unrecognized';
}

/** A matching declaration or digest does not make two evaluated interface
 * tokens identical. Compare the direct key with the exact default compiler
 * registration selected for this receiver. This is a risk, not proof the
 * bundler or custom container leaves the candidates distinct. */
export function distinctCompilerInterfaceEntry(
  receiver: ts.Expression,
  key: ts.Expression,
  owner: TypeSystemProject,
  framework: AppFrameworkContexts,
): string | undefined {
  const defaults = framework.defaultConstructors;
  if (!defaults?.size) return;
  const access = unwrapExpression(receiver);
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'container') return;
  let app = unwrapExpression(access.expression);
  if (ts.isIdentifier(app)) {
    const decl = checkerLocalSymbol(owner.checker, app)?.valueDeclaration;
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer
      || !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const)) return;
    app = unwrapExpression(decl.initializer);
  }
  if (!ts.isNewExpression(app)) return;
  const constructor = owner.readEvaluatedNode(app);
  const root = constructor && defaults.get(constructor);
  if (!root) return;
  const declaration = serviceImport(key, owner.checker);
  if (!declaration) return;
  const edges = providerEdges(declaration, framework.project);
  const [provider] = edges;
  if (edges.length !== 1 || provider?.status !== 'resolved' || !provider.runtimeFile) return;
  const token = checkerValueImportName(key, owner.checker, new Set([provider.specifier]));
  const service = token === 'ITemplateCompiler' ? '@aurelia/template-compiler'
    : token === 'IExpressionParser' ? '@aurelia/expression-parser' : undefined;
  if (!service) return;
  const imported = provider.name === 'aurelia' ? facadeDependencies(provider, service, framework.project) : [provider];
  const [requested] = imported;
  if (imported.length !== 1 || requested?.name !== service || !requested.runtimeFile || requested.status !== 'resolved') return;
  const rows = framework.packagesByRoot.get(root) ?? [];
  const renderers = new Set(rows.filter(row => row.role === 'compiler' && row.name === '@aurelia/runtime-html'
    && row.runtimeFile && row.status === 'resolved').map(row => row.runtimeFile));
  const registered = rows.filter(row => row.role === 'compiler' && row.kind === 'dependency'
    && row.name === service && renderers.has(row.importer));
  if (registered.length !== 1 || registered[0]?.status !== 'resolved' || !registered[0].runtimeFile) return;
  return canonicalTypeSystemPath(registered[0].runtimeFile) !== canonicalTypeSystemPath(requested.runtimeFile)
    ? token ?? undefined : undefined;
}

/** The declaration that introduced this local name, not a possibly merged
 * declaration selected by the checker in the target package. */
export function serviceImport(expression: ts.Expression, checker: ts.TypeChecker): ts.ImportDeclaration | null {
  const value = unwrapExpression(expression);
  const local = ts.isPropertyAccessExpression(value) ? unwrapExpression(value.expression) : value;
  if (!ts.isIdentifier(local)) return null;
  const declarations = checkerLocalSymbol(checker, local)?.declarations;
  if (declarations?.length !== 1) return null;
  const binding = declarations[0]!;
  const parent = ts.isNamespaceImport(binding) || ts.isImportSpecifier(binding) ? ts.findAncestor(binding, ts.isImportDeclaration) : null;
  return parent != null && ts.isImportDeclaration(parent) ? parent : null;
}

function providerEdges(
  declaration: ts.ImportDeclaration | ts.ExportDeclaration,
  framework: SemanticFrameworkSelection,
) {
  const specifier = declaration.moduleSpecifier;
  if (!specifier || !ts.isStringLiteralLike(specifier)) return [];
  const file = canonicalTypeSystemPath(declaration.getSourceFile().fileName);
  return framework.packages.filter(edge => edge.specifier === specifier.text
    && edge.kind === 'value' && canonicalTypeSystemPath(edge.importer) === file);
}

function facadeDependencies(
  edge: SemanticFrameworkPackage,
  service: Service | '@aurelia/template-compiler' | '@aurelia/expression-parser',
  framework: SemanticFrameworkSelection,
) {
  const file = edge.runtimeFile ?? edge.resolvedFile;
  if (edge.name !== 'aurelia' || !file) return [];
  const owner = canonicalTypeSystemPath(file);
  return framework.packages.filter(row => row.kind === 'dependency' && row.specifier === service
    && canonicalTypeSystemPath(row.importer) === owner);
}

export function hasRuntimeOwner(declaration: ts.ImportDeclaration, framework: SemanticFrameworkSelection): boolean {
  return runtimeProviders(declaration, framework, implementationContradicted).length > 0;
}

/** A linked controller can import its own copy of batch. Equal release
 * numbers do not make that copy's change records visible to the app. */
export function sharesCompilerRuntime(
  declaration: ts.ImportDeclaration, framework: SemanticFrameworkSelection, active: SemanticFrameworkProfile,
): boolean {
  function contradicted(edge: SemanticFrameworkPackage): boolean {
    // Both sides of an explicit rollback read the same physical installation.
    // The pinned freeze advertises RC.2; its exact selected entry can therefore
    // conflict with the manifest without contradicting that active profile.
    if (edge.viteAliasRisk || edge.viteRemap || edge.tsRemap || edge.previewRequest) return true;
    return implementationContradicted(edge)
      && !(active === FREEZE_PROFILE && edge.build?.state === 'conflict' && edge.build.matches.includes(active));
  }
  const providers = runtimeProviders(declaration, framework, contradicted);
  const app = framework.packages.filter(edge => edge.role === 'compiler' && edge.kind !== 'type'
    && edge.name === '@aurelia/runtime');
  const entry = providers[0]?.runtimeFile;
  return entry != null && app.length > 0 && [...providers, ...app].every(edge => edge.status === 'resolved'
    && edge.runtimeFile != null && !contradicted(edge)
    && canonicalTypeSystemPath(edge.runtimeFile) === canonicalTypeSystemPath(entry));
}

function runtimeProviders(
  declaration: ts.ImportDeclaration, framework: SemanticFrameworkSelection,
  contradicted: (edge: SemanticFrameworkPackage) => boolean,
): readonly SemanticFrameworkPackage[] {
  const candidates = providerEdges(declaration, framework);
  const provider = candidates[0];
  if (!provider || candidates.length !== 1 || provider.name !== provider.specifier || provider.status !== 'resolved'
    || provider.runtimeFile == null || contradicted(provider)) return [];
  if (provider.name === '@aurelia/runtime') return candidates;
  const dependencies = facadeDependencies(provider, '@aurelia/runtime', framework);
  return dependencies.every(edge => edge.name === edge.specifier
    && !contradicted(edge) && edge.status === 'resolved' && edge.version === provider.version) ? dependencies : [];
}

/** Veto a *previously admitted* service use on contradictory import evidence.
 * This does not discover a service, infer an implementation, or execute a wrapper.
 * Inspect the receiver and key/factory chain, not every import in the module. */
export function serviceProviderContradicted(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection,
  service: Service,
): boolean {
  if (!framework.packages.some(implementationContradicted)) return false;
  const seen = new Set<ts.Node>();
  function contradicted(node: ts.Expression): boolean {
    const value = unwrapExpression(node);
    if (seen.has(value)) return false;
    seen.add(value);
    if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
      return contradicted(value.expression) || (value.arguments?.some(contradicted) ?? false);
    }
    if (ts.isConditionalExpression(value)) return contradicted(value.whenTrue) || contradicted(value.whenFalse);
    if (ts.isPropertyAccessExpression(value) && contradicted(value.expression)) return true;
    const symbol = checkerLocalSymbol(checker, ts.isPropertyAccessExpression(value) ? value.name : value);
    return symbol?.declarations?.some(decl => {
      if (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl) || ts.isBindingElement(decl)) {
        return decl.initializer != null && contradicted(decl.initializer);
      }
      if (!ts.isImportSpecifier(decl) && !ts.isNamespaceImport(decl) && !ts.isImportClause(decl)) return false;
      const statement = ts.findAncestor(decl, ts.isImportDeclaration);
      return statement != null && ts.isImportDeclaration(statement) && providerEdges(statement, framework)
        .some(edge => implementationContradicted(edge)
          || facadeDependencies(edge, service, framework).some(implementationContradicted));
    }) ?? false;
  }
  return contradicted(expression);
}
