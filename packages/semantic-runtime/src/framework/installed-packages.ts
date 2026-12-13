import path from 'node:path';
import ts from 'typescript';

import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { publishedFrameworkTarget, type SemanticFrameworkPackage } from './versions.js';

type Role = SemanticFrameworkPackage['role'];
type Kind = SemanticFrameworkPackage['kind'];

// Follow the implementation, not a second resolution from the user's source file.
// In particular 'aurelia' also exports parser/compiler APIs which need NOT be the copies
// that the runtime's StandardConfiguration selects.
const dependencies = new Map<string, readonly string[]>([
  ['aurelia', ['@aurelia/runtime-html']],
  ['@aurelia/runtime-html', ['@aurelia/template-compiler', '@aurelia/expression-parser', '@aurelia/runtime']],
  ['@aurelia/runtime', ['@aurelia/expression-parser']],
  ['@aurelia/template-compiler', ['@aurelia/expression-parser']],
  ['@aurelia/vite-plugin', ['@aurelia/plugin-conventions']],
  ['@aurelia/router', ['@aurelia/route-recognizer', '@aurelia/runtime-html']],
]);

function roleFor(name: string): Role {
  switch (name) {
    case 'aurelia': case '@aurelia/runtime-html': return 'compiler';
    case '@aurelia/vite-plugin': return 'tooling';
    case '@aurelia/router': return 'router';
    default: return 'other';
  }
}

function frameworkName(specifier: string | null): string | null {
  return specifier?.match(/^(aurelia|@aurelia\/[\w-]+)(?:\/|$)/u)?.[1] ?? null;
}

function safeRequest(value: string | null): string | null {
  // A git or registry URL can include credentials. Never surface it as a range.
  return value != null && value.length <= 160
    && /^(?:npm:(?:@[\w-]+\/)?[\w-]+@|workspace:)?[\w.*+~^<>=| -]+$/u.test(value) ? value : null;
}

function packageRow(edge: ProjectPackageEdge, role: Role, kind: Kind): SemanticFrameworkPackage {
  const { importer, specifier, name, version, mode, linked, manifest, resolvedFile, runtimeFile } = edge;
  const expected = frameworkName(specifier);
  const supported = publishedFrameworkTarget(version) != null;
  const status = edge.opening === 'manifest-identity-mismatch' || edge.opening === 'runtime-owner-mismatch'
    || (expected != null && name != null && expected !== name) ? 'mismatch'
    : resolvedFile == null && edge.opening == null ? 'missing'
    : edge.opening === 'runtime-unavailable' || name == null || version == null ? 'unknown'
    : supported ? 'resolved' : 'unsupported';
  return Object.freeze({
    importer, specifier, name, version, role, kind, mode, linked, manifest, resolvedFile,
    runtimeFile, status, requested: safeRequest(edge.requested),
  });
}

function importsCompiler(statement: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
  if (clause?.name != null) return true;
  const bindings = ts.isExportDeclaration(statement) ? statement.exportClause : clause?.namedBindings;
  if (bindings == null || !('elements' in bindings)) return true;
  return bindings.elements.some(element =>
    !element.isTypeOnly && ['Aurelia', 'StandardConfiguration', 'default'].includes((element.propertyName ?? element.name).text));
}

function typeOnly(statement: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    return statement.isTypeOnly || (clause != null && ts.isNamedExports(clause)
      && clause.elements.length !== 0 && clause.elements.every(row => row.isTypeOnly));
  }
  const clause = statement.importClause;
  if (clause == null) return false;
  const bindings = clause.namedBindings;
  return clause.isTypeOnly || (clause.name == null && bindings != null && ts.isNamedImports(bindings)
    && bindings.elements.length !== 0 && bindings.elements.every(row => row.isTypeOnly));
}

/** Per-generation importer → concrete implementation closure. No evaluation of installed JS.
 * App-root selection uses the importer at the admitted app, not all the decorator imports in the project.
 */
export class FrameworkPackageGraph {
  readonly packages: readonly SemanticFrameworkPackage[];
  private readonly imports = new Map<string, Map<string, Set<SemanticFrameworkPackage>>>();
  private readonly redirects = new Map<string, Set<string>>();

  constructor(typeSystem: TypeSystemProject, app: StaticProjectEvaluationResult, tooling: StaticProjectEvaluationResult) {
    const rows = new Map<string, SemanticFrameworkPackage>();
    const children = new Map<SemanticFrameworkPackage, readonly SemanticFrameworkPackage[]>();
    const visit = (owner: TypeSystemProject, edge: ProjectPackageEdge, role: Role, kind: Kind): SemanticFrameworkPackage => {
      const key = JSON.stringify([owner.configFilePath, edge.importer, edge.specifier, edge.mode, kind, role]);
      const prior = rows.get(key);
      if (prior != null) return prior;
      const row = packageRow(edge, role, kind);
      rows.set(key, row);
      const importer = row.runtimeFile ?? row.resolvedFile;
      // The router's own runtime-html is a skew witness, never the app's compiler authority.
      const deps = row.name == null || (role === 'router' && kind === 'dependency') ? null : dependencies.get(row.name);
      if (kind !== 'type' && row.status !== 'mismatch' && deps != null && importer != null) {
        const mode = row.mode === 'import' ? ts.ModuleKind.ESNext : row.mode === 'require' ? ts.ModuleKind.CommonJS : undefined;
        children.set(row, deps.map(name => visit(owner, owner.readImplementationPackageEdge(importer, name, mode), role, 'dependency')));
      }
      return row;
    };
    const seen = new Set<string>();
    for (const evaluation of [app, tooling]) {
      for (const { sourceFile } of evaluation.readEvaluatedSources()) {
        if (!path.isAbsolute(sourceFile.fileName)) continue;
        const key = canonicalTypeSystemPath(sourceFile.fileName);
        if (seen.has(key)) continue;
        seen.add(key);
        const roots = new Map<string, Set<SemanticFrameworkPackage>>();
        const redirects = new Set<string>();
        const add = (edge: ProjectPackageEdge, kind: Kind, canProvideCompiler = true) => {
          const name = frameworkName(edge.specifier) ?? frameworkName(edge.name)
            ?? frameworkName(edge.requested?.match(/^npm:(.+)@[^@]+$/u)?.[1] ?? null);
          if (name == null) {
            if (kind === 'value' && edge.resolvedFile != null) redirects.add(canonicalTypeSystemPath(edge.resolvedFile));
            return;
          }
          const row = visit(typeSystem.forSourceFile(sourceFile.fileName), edge, roleFor(name), kind);
          if (canProvideCompiler && kind === 'value' && row.role === 'compiler') {
            const closure = new Set([row]);
            for (const parent of closure) for (const child of children.get(parent) ?? []) closure.add(child);
            roots.set(edge.specifier, closure);
          }
        };
        for (const statement of sourceFile.statements) {
          if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
            const specifier = statement.moduleSpecifier;
            if (specifier == null || !ts.isStringLiteralLike(specifier)) continue;
            // Relative re-exports and importers of local facades retain the facade's own package edge.
            if (specifier.text.startsWith('.') && /\.(?:css|html|json|svg)$/iu.test(specifier.text)) continue;
            add(typeSystem.readImportPackageEdge(specifier), typeOnly(statement) ? 'type' : 'value', importsCompiler(statement));
          } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) {
            const expression = statement.moduleReference.expression;
            if (ts.isStringLiteralLike(expression)) {
              add(typeSystem.readPackageEdge(sourceFile.fileName, expression.text, ts.ModuleKind.CommonJS),
                statement.isTypeOnly ? 'type' : 'value');
            }
          } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
              const init = declaration.initializer;
              if (init == null || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)
                || init.expression.text !== 'require' || init.arguments.length !== 1) continue;
              const argument = init.arguments[0]!;
              if (ts.isStringLiteralLike(argument) && frameworkName(argument.text) != null) {
                add(typeSystem.readPackageEdge(sourceFile.fileName, argument.text, ts.ModuleKind.CommonJS), 'value');
              }
            }
          }
        }
        if (roots.size > 0) this.imports.set(key, roots);
        if (redirects.size > 0) this.redirects.set(key, redirects);
      }
    }
    this.packages = Object.freeze([...rows.values()].sort((a, b) =>
      a.importer.localeCompare(b.importer) || a.specifier.localeCompare(b.specifier) || a.kind.localeCompare(b.kind)));
  }

  forImporter(fileName: string, specifier?: string): readonly SemanticFrameworkPackage[] {
    const origin = canonicalTypeSystemPath(fileName);
    const files = new Set([origin]);
    const closure = new Set<SemanticFrameworkPackage>();
    for (const file of files) {
      const imports = this.imports.get(file);
      if (imports == null) {
        for (const dependency of this.redirects.get(file) ?? []) files.add(dependency);
        continue;
      }
      for (const [name, rows] of imports) {
        if (file === origin && specifier != null && name !== specifier) continue;
        for (const row of rows) closure.add(row);
      }
    }
    return this.packages.filter(row => row.role !== 'compiler' || closure.has(row));
  }
}
