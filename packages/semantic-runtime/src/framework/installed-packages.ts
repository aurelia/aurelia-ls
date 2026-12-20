import path from 'node:path';
import ts from 'typescript';

import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { ProjectModuleResolutionOpeningKind, ProjectModuleResolver, type ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import type { SemanticRuntimeInputReadScope } from '../kernel/project-input.js';
import { divergentConsumerDeclarations, frameworkBuild, frameworkDeclarationInspector, frameworkEntryInspector } from './build-identity.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { isFrameworkPreviewRequest, publishedFrameworkTarget, type SemanticFrameworkPackage } from './versions.js';

type Role = SemanticFrameworkPackage['role'];
type Kind = SemanticFrameworkPackage['kind'];

// Follow the implementation, not a second resolution from the user's source file.
// In particular 'aurelia' also exports parser/compiler APIs which need NOT be the copies
// that the runtime's StandardConfiguration selects.
const dependencies = new Map<string, readonly string[]>([
  ['aurelia', ['@aurelia/runtime-html', '@aurelia/kernel', '@aurelia/runtime']],
  ['@aurelia/runtime-html', ['@aurelia/template-compiler', '@aurelia/expression-parser', '@aurelia/runtime', '@aurelia/kernel']],
  ['@aurelia/runtime', ['@aurelia/expression-parser', '@aurelia/kernel']],
  ['@aurelia/validation-html', ['@aurelia/validation']],
  ['@aurelia/validation-i18n', ['@aurelia/validation', '@aurelia/validation-html']],
  ['@aurelia/template-compiler', ['@aurelia/expression-parser', '@aurelia/kernel']],
  ['@aurelia/vite-plugin', ['@aurelia/plugin-conventions']],
  ['@aurelia/webpack-loader', ['@aurelia/plugin-conventions']],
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

// Keep malformed metadata (including ranges and URLs) out of a semver field. The
// supported policy remains exact: syntactically valid is not semantically supported.
function installedSemver(value: string | null): string | null {
  if (value == null || value.length > 256) return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/u.exec(value);
  return match == null || match[4]?.split('.').some(id => /^0\d+$/u.test(id)) ? null : value;
}

function packageRow(edge: ProjectPackageEdge, role: Role, kind: Kind, inputs: SemanticRuntimeInputReadScope): SemanticFrameworkPackage {
  const { importer, specifier, name, mode, linked, manifest, resolvedFile, runtimeFile } = edge;
  const version = installedSemver(edge.version);
  const expected = frameworkName(specifier);
  const supported = publishedFrameworkTarget(version) != null;
  const status = edge.opening === ProjectModuleResolutionOpeningKind.ManifestIdentityMismatch || edge.opening === 'runtime-owner-mismatch'
    || (expected != null && name != null && expected !== name) ? 'mismatch'
    : resolvedFile == null && edge.opening == null ? 'missing'
    : edge.opening === 'runtime-unavailable' || name == null || version == null ? 'unknown'
    : supported ? 'resolved' : 'unsupported';
  return Object.freeze({
    importer, specifier, name, version, role, kind, mode, linked, manifest, resolvedFile,
    runtimeFile, status, requested: safeRequest(edge.requested),
    ...(kind === 'type' || status === 'mismatch' ? {} : { build: frameworkBuild(edge, version, inputs) }),
    ...(isFrameworkPreviewRequest(edge.requested) ? { previewRequest: true as const } : {}),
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

// A facade's type exports can resolve through a private copy, or through
// checker paths that do not govern its JavaScript imports. Follow only the
// declaration re-exports used by the source, never the implementation graph.
function facadeTypeExports(
  owner: TypeSystemProject,
  row: SemanticFrameworkPackage,
  source: ts.StringLiteralLike,
): readonly ts.StringLiteralLike[] {
  if (row.name !== 'aurelia' || !row.resolvedFile || row.status === 'mismatch') return [];
  const parent = source.parent;
  const imports = ts.isImportDeclaration(parent) ? parent.importClause?.namedBindings
    : ts.isExportDeclaration(parent) ? parent.exportClause : null;
  let qualifier = ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent) ? parent.parent.qualifier : undefined;
  while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
  const names = imports && (ts.isNamedImports(imports) || ts.isNamedExports(imports))
    ? new Set(imports.elements.filter(item => row.kind === 'type' || item.isTypeOnly)
      .map(item => (item.propertyName ?? item.name).text)) : qualifier ? new Set([qualifier.text]) : null;
  if (row.kind !== 'type' && !names?.size) return [];
  const entry = owner.readProgramSourceFileByHostPath(row.resolvedFile);
  if (!entry) return [];
  const exports: ts.StringLiteralLike[] = [];
  for (const statement of entry.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const literal = statement.moduleSpecifier;
    if (!literal || !ts.isStringLiteralLike(literal)
      || (literal.text !== '@aurelia/runtime-html' && literal.text !== '@aurelia/runtime'
        && literal.text !== '@aurelia/template-compiler')) continue;
    const clause = statement.exportClause;
    if (names && clause && ts.isNamedExports(clause) && !clause.elements.some(item => names.has(item.name.text))) continue;
    exports.push(literal);
  }
  return exports;
}

/** Per-generation importer → concrete implementation closure. No evaluation of installed JS.
 * App-root selection uses the importer at the admitted app, not all the decorator imports in the project.
 */
export class FrameworkPackageGraph {
  readonly packages: readonly SemanticFrameworkPackage[];
  readonly conventions: readonly SemanticFrameworkPackage[];
  readonly webpack: readonly SemanticFrameworkPackage[];
  readonly divergentDeclarations: ReadonlySet<string>;
  // A file can import AND require the same specifier. Use the exact literal
  // referenced by the admitted value, not whichever spelling was seen last.
  private readonly imports = new Map<string, Map<number, SemanticFrameworkPackage>>();
  private readonly children = new Map<SemanticFrameworkPackage, readonly SemanticFrameworkPackage[]>();
  private readonly logicalEntries = new Map<SemanticFrameworkPackage, string>();
  private readonly linkedImporters = new Map<string, readonly string[]>();

  constructor(
    private readonly typeSystem: TypeSystemProject,
    app: StaticProjectEvaluationResult,
    tooling: StaticProjectEvaluationResult,
    private readonly inputs: SemanticRuntimeInputReadScope,
    admittedViteFactories: readonly ts.Node[] = [],
    webpackConfig?: ts.SourceFile,
  ) {
    const rows = new Map<string, SemanticFrameworkPackage>();
    // Resolution reads belong to this capture. Share only probes *from* a
    // selected entry; never skip the importing site's own resolution.
    const probes = new Map<string, ProjectPackageEdge>();
    const inspect = frameworkEntryInspector(inputs);
    const declarations = frameworkDeclarationInspector(inputs);
    const visit = (
      owner: TypeSystemProject, edge: ProjectPackageEdge, role: Role, kind: Kind, fromCompiler = false,
    ): SemanticFrameworkPackage => {
      const key = JSON.stringify([owner.configFilePath, edge.importer, edge.specifier, edge.mode, kind, role]);
      const prior = rows.get(key);
      if (prior != null) return prior;
      const evidence = declarations(packageRow(edge, role, kind, inputs));
      // TS can select both the declaration and its supposed JS witness
      // through the same paths mapping. Keep both facts without promoting
      // a checker-only choice to an installed runtime decision.
      const selectedRow = kind === 'value' && evidence.status === 'resolved' && owner.disagreesWithBareImport(edge)
        ? Object.freeze({ ...evidence, status: 'unknown' as const, tsRemap: true as const })
        : evidence;
      // A spelling decision can change which source a template read edits.
      // Keep that decision current when *only* a conditional entry changes.
      const spellingOwner = role === 'compiler' && (edge.name === '@aurelia/template-compiler'
        || (fromCompiler && edge.name === '@aurelia/kernel'));
      let row = spellingOwner ? inspect(selectedRow) : selectedRow;
      rows.set(key, row);
      const importer = row.runtimeFile ?? row.resolvedFile;
      // The router's own runtime-html is a skew witness, never the app's compiler authority.
      const deps = row.name == null || (role === 'router' && kind === 'dependency') ? null : dependencies.get(row.name);
      if (kind !== 'type' && row.status !== 'mismatch' && deps != null && importer != null) {
        const mode = row.mode === 'import' ? ts.ModuleKind.ESNext : row.mode === 'require' ? ts.ModuleKind.CommonJS : undefined;
        const children = deps.map(name => {
          const input = JSON.stringify([owner.configFilePath, importer, name, mode]);
          let selected = probes.get(input);
          if (selected == null) {
            selected = owner.readImplementationPackageEdge(importer, name, mode);
            probes.set(input, selected);
          }
          // The facade may re-export runtime APIs from a different copy.
          // That edge matters to services but cannot select the renderer.
          const childRole = row.name === 'aurelia' && name === '@aurelia/runtime' ? 'other' : role;
          return visit(owner, selected, childRole, 'dependency', row.name === '@aurelia/template-compiler');
        });
        // A byte-identical development facade can be a symlink into a
        // different dependency tree. Inspect the selectors *before* a
        // receipt can authorize a spelling-sensitive edit. No need to
        // widen editor reads for roots with no verifiable compiler.
        if (role === 'compiler' && children.some(child => child.build?.variantFiles
          && (child.name === '@aurelia/template-compiler' || child.name === '@aurelia/runtime-html'))) {
          row = inspect(row);
          rows.set(key, row);
        }
        this.children.set(row, children);
        if (edge.logicalRuntimeFile) this.logicalEntries.set(row, edge.logicalRuntimeFile);
      }
      return row;
    };
    const seen = new Set<string>();
    for (const evaluation of [app, tooling]) {
      for (const { sourceFile, packageOrigin } of evaluation.readEvaluatedSources()) {
        if (!path.isAbsolute(sourceFile.fileName)) continue;
        const key = canonicalTypeSystemPath(sourceFile.fileName);
        if (packageOrigin?.directImports.length && !packageOrigin.buildLinks.length) {
          const paths = new Set(this.linkedImporters.get(key));
          for (const edge of packageOrigin.directImports) paths.add(edge.logicalRuntimePath);
          this.linkedImporters.set(key, [...paths]);
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const roots = new Map<number, SemanticFrameworkPackage>();
        const add = (source: ts.StringLiteralLike, edge: ProjectPackageEdge, kind: Kind, canProvideCompiler = true) => {
          const name = frameworkName(edge.specifier) ?? frameworkName(edge.name)
            ?? frameworkName(edge.requested?.match(/^npm:(.+)@[^@]+$/u)?.[1] ?? null);
          if (name == null) return;
          const owner = typeSystem.forSourceFile(sourceFile.fileName);
          const row = visit(owner, edge, roleFor(name), kind);
          // The umbrella re-exports these tokens directly. They need
          // not be the modules used by runtime-html's registrations.
          // Don't add them to the compiler selection for this app.
          if (kind === 'value' && row.name === 'aurelia' && row.runtimeFile && row.status === 'resolved') {
            for (const token of importedCompilerTokens(source)) {
              const mode = row.mode === 'require' ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
              visit(owner, owner.readImplementationPackageEdge(row.runtimeFile, token, mode), 'other', 'dependency');
            }
          }
          for (const literal of facadeTypeExports(owner, row, source)) {
            // With identical package IDs TypeScript can reuse the first
            // barrel's statements in a different copy. Resolve the importer
            // at this physical barrel, not at the redirected syntax node.
            const barrel = row.resolvedFile!;
            const imported = canonicalTypeSystemPath(literal.getSourceFile().fileName) === canonicalTypeSystemPath(barrel)
              ? owner.readImportPackageEdge(literal)
              : owner.readPackageEdge(barrel, literal.text, row.mode === 'require' ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext);
            visit(owner, imported, 'other', 'type');
          }
          if (kind === 'value' && (row.role === 'tooling' || (canProvideCompiler && row.role === 'compiler'))) {
            roots.set(source.getStart(sourceFile), row);
          }
        };
        for (const statement of sourceFile.statements) {
          if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
            const specifier = statement.moduleSpecifier;
            if (specifier == null || !ts.isStringLiteralLike(specifier)) continue;
            // The evaluator follows local barrels. Read their own imports and re-exports below;
            // treating all relative dependencies as possible compiler owners borrows unrelated apps.
            if (specifier.text.startsWith('.') || specifier.text.startsWith('node:')) continue;
            add(specifier, typeSystem.readImportPackageEdge(specifier), typeOnly(statement) ? 'type' : 'value',
              importsCompiler(statement));
          } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) {
            const expression = statement.moduleReference.expression;
            if (ts.isStringLiteralLike(expression)) {
              add(expression, typeSystem.readPackageEdge(sourceFile.fileName, expression.text, ts.ModuleKind.CommonJS),
                statement.isTypeOnly ? 'type' : 'value');
            }
          } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
              const init = declaration.initializer;
              if (init == null || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)
                || init.expression.text !== 'require' || init.arguments.length !== 1) continue;
              const argument = init.arguments[0]!;
              if (ts.isStringLiteralLike(argument) && frameworkName(argument.text) != null) {
                add(argument, typeSystem.readPackageEdge(sourceFile.fileName, argument.text, ts.ModuleKind.CommonJS), 'value');
              }
            }
          }
        }
        // Inline type queries also participate in TS package-ID merging.
        // Retain each physical importer and its resolution-mode attribute;
        // a dynamic import() call is not a type query or an admission here.
        if (/\bimport\s*[(/]/u.test(sourceFile.text)) {
          const visitType = (node: ts.Node): void => {
            if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
              const literal = node.argument.literal;
              if (ts.isStringLiteralLike(literal) && !literal.text.startsWith('.') && !literal.text.startsWith('node:')) {
                add(literal, typeSystem.readImportPackageEdge(literal), 'type');
              }
            }
            ts.forEachChild(node, visitType);
          };
          ts.forEachChild(sourceFile, visitType);
        }
        if (roots.size > 0) this.imports.set(key, roots);
      }
    }
    const readRequire = (file: string) => {
      const owner = typeSystem.forSourceFile(file);
      return visit(owner, owner.readPackageEdge(file, '@aurelia/vite-plugin', ts.ModuleKind.CommonJS), 'tooling', 'value');
    };
    const selected = [...new Set(admittedViteFactories)].map(source => this.forConventions(source, readRequire));
    const first = selected[0];
    this.conventions = first != null && selected.every(rows => sameConventionProvider(first, rows)) ? first : [];
    // webpack resolves a rule's string loader request at the root config,
    // not from the component, a Vite factory or a file containing an imported rule.
    // The loader in these releases is CommonJS and calls its own preprocessor.
    if (webpackConfig) {
      const file = webpackConfig.fileName;
      const owner = typeSystem.forSourceFile(file);
      // A TS paths entry can redirect an authored import, never this string loader.
      const resolver = new ProjectModuleResolver(owner.project.rootDir, {
        module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, allowJs: true,
      }, inputs.host);
      const loader = visit(owner, resolver.resolvePackageEdge(file, '@aurelia/webpack-loader', ts.ModuleKind.CommonJS),
        'tooling', 'value');
      this.webpack = [loader, ...(this.children.get(loader) ?? [])];
    } else {
      this.webpack = [];
    }
    this.packages = Object.freeze([...rows.values()].sort((a, b) =>
      a.importer.localeCompare(b.importer) || a.specifier.localeCompare(b.specifier) || a.kind.localeCompare(b.kind)));
    this.divergentDeclarations = divergentConsumerDeclarations(this.packages, inputs);
  }

  /** The consuming JS module can itself be the target of a package link.
   * Preserve each admitted locator independently of TS's module identity. */
  logicalImportersFor(row: SemanticFrameworkPackage): readonly string[] | undefined {
    return this.linkedImporters.get(canonicalTypeSystemPath(row.importer));
  }

  disagreesWithDedupe(edge: SemanticFrameworkPackage, root: string): boolean {
    return this.typeSystem.forSourceFile(edge.importer).disagreesWithBareImport(edge, root);
  }

  /**
   * Following a symlink can change where the next package is found, even
   * when the facade bytes are identical. Carry the command's importer
   * through the selected closure, not just one level below the application.
   */
  linkDisagreements(
    rows: readonly SemanticFrameworkPackage[], preserve: boolean,
    dedupe: (specifier: string) => { root: string; optional: boolean } | undefined,
  ): ReadonlySet<SemanticFrameworkPackage> {
    const changed = new Set<SemanticFrameworkPackage>();
    const visited = new Map<SemanticFrameworkPackage, Set<string>>();
    const physical = (file: string) => this.inputs.host.realpath(file);

    const visit = (owner: TypeSystemProject, row: SemanticFrameworkPackage, importer: string): void => {
      if (!row.runtimeFile) return;
      const selection = dedupe(row.specifier);
      // An unknown list may or may not contain the ID. Check both choices
      // before trusting an unchanged file as authority for its dependencies.
      const roots = selection?.optional ? [selection.root, undefined] : [selection?.root];
      for (const root of roots) {
        let next: string | null;
        if (!root && canonicalTypeSystemPath(importer) === canonicalTypeSystemPath(row.importer)) {
          next = preserve ? this.logicalEntries.get(row) ?? row.runtimeFile : physical(row.runtimeFile);
        } else {
          const mode = row.mode === 'require' ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
          const candidate = owner.readImplementationPackageEdge(importer, row.specifier, mode, root);
          if (!candidate.runtimeFile || canonicalTypeSystemPath(physical(candidate.runtimeFile))
            !== canonicalTypeSystemPath(physical(row.runtimeFile))) {
            changed.add(row);
            continue;
          }
          next = preserve ? candidate.logicalRuntimeFile : physical(candidate.runtimeFile);
        }
        const children = this.children.get(row);
        if (!next || !children) continue;
        const paths = visited.get(row) ?? new Set<string>();
        const id = canonicalTypeSystemPath(next);
        if (paths.has(id)) continue;
        paths.add(id);
        visited.set(row, paths);
        for (const child of children) visit(owner, child, next);
      }
    };
    for (const row of rows) {
      if (row.kind !== 'value' || row.role === 'tooling' || !row.runtimeFile) continue;
      const linked = this.logicalImportersFor(row);
      if (!linked && !this.children.has(row)) continue;
      const owner = this.typeSystem.forSourceFile(row.importer);
      if (linked) {
        for (const file of linked) visit(owner, row, preserve ? file : physical(file));
      } else visit(owner, row, row.importer);
    }
    if (preserve) {
      // Vite can instantiate a single physical file under two IDs. A linked
      // controller's batch() then writes through a different observer queue
      // than the one used by the app. Veto the provider join, not the app
      // compiler or an unrelated import of a different framework package.
      const runtimes = new Map<string, Set<string>>();
      for (const [row, paths] of visited) {
        if (row.role !== 'compiler' || row.name !== '@aurelia/runtime' || !row.runtimeFile) continue;
        const entry = canonicalTypeSystemPath(row.runtimeFile);
        const ids = runtimes.get(entry) ?? new Set<string>();
        for (const id of paths) ids.add(id);
        runtimes.set(entry, ids);
      }
      for (const [row, paths] of visited) {
        if (row.role === 'compiler' || row.name !== '@aurelia/runtime' || !row.runtimeFile) continue;
        const ids = runtimes.get(canonicalTypeSystemPath(row.runtimeFile));
        if (ids && (ids.size !== 1 || paths.size !== 1 || !ids.has(paths.values().next().value!))) changed.add(row);
      }
    }
    return changed;
  }

  private at(specifier: ts.StringLiteralLike): SemanticFrameworkPackage | undefined {
    const file = specifier.getSourceFile();
    return this.imports.get(canonicalTypeSystemPath(file.fileName))?.get(specifier.getStart(file));
  }

  /** Follow only the factory selected by convention admission. A second plugin
   * import in a helper or a dormant module is not its implementation. */
  private forConventions(
    source: ts.Node,
    readRequire: (file: string) => SemanticFrameworkPackage,
  ): readonly SemanticFrameworkPackage[] {
    const statement = ts.findAncestor(source, node => ts.isImportDeclaration(node) || ts.isExportDeclaration(node));
    const specifier = statement?.moduleSpecifier ?? (ts.isCallExpression(source) ? source.arguments[0] : null);
    const indexed = specifier != null && ts.isStringLiteralLike(specifier) ? this.at(specifier) : undefined;
    // The tooling evaluator has proved this exact require supplied the Vite
    // factory. It may be inside a member access, a plugin list or a command
    // callback. Resolve it from its own file, not a scan of incidental calls.
    const plugin = indexed ?? (ts.isCallExpression(source) ? readRequire(source.getSourceFile().fileName) : undefined);
    if (plugin?.role !== 'tooling' || plugin.specifier !== '@aurelia/vite-plugin') return [];
    return [plugin, ...(this.children.get(plugin) ?? [])];
  }

  forApp(imports: readonly ts.StringLiteralLike[], fallback: string | null): readonly SemanticFrameworkPackage[] {
    const closure = new Set<SemanticFrameworkPackage>();
    for (const specifier of imports) {
      const row = this.at(specifier);
      if (row?.role === 'compiler') closure.add(row);
    }
    if (imports.length === 0 && fallback != null) {
      for (const row of this.imports.get(canonicalTypeSystemPath(fallback))?.values() ?? []) {
        if (row.role === 'compiler') closure.add(row);
      }
    }
    for (const parent of closure) for (const child of this.children.get(parent) ?? []) closure.add(child);
    return this.packages.filter(row => row.role !== 'compiler' || closure.has(row));
  }
}

function importedCompilerTokens(source: ts.StringLiteralLike): readonly string[] {
  const parent = source.parent;
  const bindings = ts.isImportDeclaration(parent) ? parent.importClause?.namedBindings
    : ts.isExportDeclaration(parent) ? parent.exportClause : undefined;
  if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) return [];
  const result = new Set<string>();
  for (const binding of bindings.elements) {
    if (binding.isTypeOnly) continue;
    const token = (binding.propertyName ?? binding.name).text;
    if (token === 'ITemplateCompiler') result.add('@aurelia/template-compiler');
    if (token === 'IExpressionParser') result.add('@aurelia/expression-parser');
  }
  return [...result];
}

/** Separate importers can select the same concrete pair. Equal versions alone
 * do not join conditional entries or a helper's private installation. */
function sameConventionProvider(
  left: readonly SemanticFrameworkPackage[],
  right: readonly SemanticFrameworkPackage[],
): boolean {
  return left.length === right.length && left.every((row, index) => {
    const other = right[index]!;
    return row === other || (row.runtimeFile != null && row.runtimeFile === other.runtimeFile
      && row.manifest === other.manifest && row.mode === other.mode
      && row.status === other.status && row.version === other.version && row.previewRequest === other.previewRequest);
  });
}
