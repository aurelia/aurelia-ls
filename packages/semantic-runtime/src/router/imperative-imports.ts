import ts from 'typescript';

import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { DefaultStaticEvaluationGuardrails } from '../evaluation/policy.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import type { TypeSystemProject } from '../type-system/project.js';

/** Which package actually supplied this binding? A checker symbol alone loses the
 * importing edge when equal package IDs have been merged. Follow local barrels to
 * the *last authored specifier*, then check that the requested export exists. */
export interface NavigationImport {
  readonly name: string;
  readonly manifest: string | null;
  /** One package can expose a second bundle with distinct DI tokens. */
  readonly runtimeFile?: string | null;
  /** resolve() consults a module-local currentContainer, even through the aurelia facade. */
  readonly kernelManifest?: string;
  readonly registration?: ProjectPackageEdge;
  readonly reason: string | null;
}

const router = new Set([
  'IRouter', 'Router', 'IContextRouter', 'IRouteContext', 'RouteContext', 'IRouteViewModel', 'RouteNode', 'IRouterEvents',
  'LegacyUrlSyntax', 'ILocationManager', 'IRouterOptions',
]);
const kernel = new Set(['resolve', 'lazy', 'IContainer', 'inject']);

/** One reader per captured app. Declaration and value imports are separate:
 * an erased import can declare a function contract, but cannot supply a DI key. */
export class NavigationImports {
  private readonly imports = new WeakMap<ts.Node, NavigationImport | null>();
  private readonly annotations = new WeakMap<ts.Node, NavigationImport | null>();
  private depth = 0;

  constructor(
    private readonly types: TypeSystemProject,
    private readonly admitted?: ReadonlySet<ts.SourceFile>,
  ) {}

  value(source: ts.Expression): NavigationImport | null {
    const owner = this.types.forSourceFile(source.getSourceFile().fileName);
    const node = owner.readProgramExpression(source);
    return node == null ? null : this.read(node, false);
  }

  /** DI has already admitted this registry. Follow its value (or namespace
   * member) back to its own edge, including a re-export used by customize. */
  registry(source: ts.Node): ProjectPackageEdge | null {
    const registry = ts.isNamespaceImport(source)
      ? this.fromSpecifier(source.parent.parent.moduleSpecifier, 'RouterConfiguration', false, source.parent.isTypeOnly)
      : ts.isExportDeclaration(source) && source.exportClause == null && source.moduleSpecifier != null
        ? this.fromSpecifier(source.moduleSpecifier, 'RouterConfiguration', false, source.isTypeOnly)
        : this.read(source, false);
    return registry?.reason == null ? registry?.registration ?? null : null;
  }

  type(node: ts.TypeNode): NavigationImport | null {
    return this.read(node, true);
  }

  private read(node: ts.Node, annotation: boolean): NavigationImport | null {
    const cache = annotation ? this.annotations : this.imports;
    if (cache.has(node)) return cache.get(node)!;
    if (this.depth >= DefaultStaticEvaluationGuardrails.maxExpressionDepth) return null;
    cache.set(node, null);
    ++this.depth;
    try {
      const result = this.reference(node, annotation);
      cache.set(node, result);
      return result;
    } finally { --this.depth; }
  }

  private reference(node: ts.Node, annotation: boolean): NavigationImport | null {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
      return this.read(node.expression, annotation);
    }
    if (ts.isParenthesizedTypeNode(node)) return this.read(node.type, annotation);
    if (ts.isExpressionWithTypeArguments(node)) return this.read(node.expression, annotation);
    if (ts.isTypeReferenceNode(node)) return this.read(node.typeName, true);
    if (ts.isImportTypeNode(node) && !node.isTypeOf && node.qualifier != null && ts.isIdentifier(node.qualifier)
      && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      return this.fromModule(node.argument.literal, node.qualifier.text, true);
    }

    const types = this.types.forSourceFile(node.getSourceFile().fileName);
    if (ts.isQualifiedName(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const prefix = ts.isQualifiedName(node) ? node.left : node.expression;
      const member = ts.isQualifiedName(node) ? node.right : ts.isPropertyAccessExpression(node) ? node.name
        : node.argumentExpression;
      if (!ts.isIdentifier(prefix) || (ts.isElementAccessExpression(node) && !ts.isStringLiteralLike(member))) return null;
      const namespace = types.readProgramSymbolAtLocation(prefix)?.declarations?.[0];
      if (namespace == null || !ts.isNamespaceImport(namespace)) return null;
      if (!ts.isStringLiteralLike(member) && !ts.isIdentifier(member)) return null;
      return this.fromSpecifier(namespace.parent.parent.moduleSpecifier, member.text, annotation, namespace.parent.isTypeOnly);
    }

    if (ts.isIdentifier(node)) {
      const decl = types.readProgramSymbolAtLocation(node)?.declarations?.[0];
      return decl == null ? null : this.read(decl, annotation);
    }
    if (ts.isImportClause(node) && node.name != null) {
      return this.fromSpecifier(node.parent.moduleSpecifier, 'default', annotation, node.isTypeOnly);
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals) return this.read(node.expression, annotation);
    if (ts.isImportSpecifier(node)) {
      const clause = node.parent.parent;
      return this.fromSpecifier(clause.parent.moduleSpecifier, (node.propertyName ?? node.name).text, annotation,
        clause.isTypeOnly || node.isTypeOnly);
    }
    if (ts.isExportSpecifier(node)) {
      const statement = node.parent.parent;
      const erased = statement.isTypeOnly || node.isTypeOnly;
      if (statement.moduleSpecifier != null) {
        return this.fromSpecifier(statement.moduleSpecifier, (node.propertyName ?? node.name).text, annotation, erased);
      }
      const specifier = types.readProgramNode(node);
      if (specifier == null) return null;
      const declaration = types.checker.getExportSpecifierLocalTargetSymbol(specifier)?.declarations?.[0];
      return declaration == null ? null : qualify(this.read(declaration, annotation), !annotation && erased);
    }
    if (ts.isTypeAliasDeclaration(node) && annotation) return this.read(node.type, true);
    if (ts.isVariableDeclaration(node) && node.initializer != null && ts.isVariableDeclarationList(node.parent)
      && (node.parent.flags & ts.NodeFlags.Const) !== 0) return this.read(node.initializer, annotation);
    return null;
  }

  private fromSpecifier(
    source: ts.Expression, name: string, annotation: boolean, erased: boolean,
  ): NavigationImport | null {
    return !ts.isStringLiteralLike(source) ? null
      : qualify(this.fromModule(source, name, annotation), !annotation && erased);
  }

  private fromModule(source: ts.StringLiteralLike, name: string, annotation: boolean, hops = 0): NavigationImport | null {
    if (hops + this.depth >= DefaultStaticEvaluationGuardrails.maxExpressionDepth) return null;
    const types = this.types.forSourceFile(source.getSourceFile().fileName);
    const checker = types.checker;
    const module = types.readProgramSymbolAtLocation(source);
    const offered = module == null ? null : checker.getExportsOfModule(module).find(item => item.name === name);
    const edge = types.readImportPackageEdge(source);
    const selected = edge.name ?? source.text;
    // Registration is an existing DI product, not a new receiver inferred
    // from a declaration. Preserve declaration-only package version evidence
    // here; a call still needs independent value and implementation evidence.
    if (edge.name === '@aurelia/router' && name === 'RouterConfiguration' && !annotation && edge.opening == null) {
      return { name, manifest: edge.manifest, registration: edge, reason: null };
    }
    if ((selected === '@aurelia/router' && router.has(name))
      || ((selected === 'aurelia' || selected === '@aurelia/runtime-html') && name === 'lifecycleHooks')
      || ((selected === 'aurelia' || selected === '@aurelia/kernel') && kernel.has(name))) {
      const symbol = annotation ? offered : resolveValueAlias(checker, offered);
      const reason = edge.opening != null || edge.manifest == null
        ? 'The package backing ' + name + ' could not be verified.'
        : symbol == null || (!annotation && !(symbol.flags & ts.SymbolFlags.Value))
          ? 'The selected package does not establish a ' + (annotation ? 'type' : 'runtime') + ' export for ' + name + '.'
          : !(annotation && name === 'RouteNode')
            && edge.runtimeFile == null && edge.resolvedFile != null && /\.d\.[cm]?ts$/iu.test(edge.resolvedFile)
            ? 'Only declarations were resolved for ' + name + '; the runtime package entry is unverified.' : null;
      if ((name === 'resolve' || name === 'IContainer') && reason == null && !annotation) {
        const kernelEdge = selected === '@aurelia/kernel' ? edge
          : edge.runtimeFile == null ? null : types.readImplementationPackageEdge(edge.runtimeFile, '@aurelia/kernel');
        if (kernelEdge?.name === '@aurelia/kernel' && kernelEdge.opening == null && kernelEdge.manifest != null) {
          return { name, manifest: edge.manifest, kernelManifest: kernelEdge.manifest, reason };
        }
      }
      return { name, manifest: edge.manifest, runtimeFile: edge.runtimeFile, reason };
    }
    const declaration = offered?.declarations?.[0];
    const file = module?.declarations?.find(ts.isSourceFile);
    if (declaration == null || file == null || file.isDeclarationFile
      || (!this.admitted?.has(file) && types.readProjectEditableProgramSourceFileByHostPath(file.fileName) == null)) return null;
    // A named re-export has a concrete checker declaration. An export-star may
    // instead return the terminal symbol, with no alias declaration at all.
    if (declaration.getSourceFile() === file) return this.read(declaration, annotation);
    let star: ts.StringLiteralLike | null = null;
    for (const statement of file.statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause != null
        || statement.moduleSpecifier == null || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
      const provider = types.readProgramSymbolAtLocation(statement.moduleSpecifier);
      if (provider == null || !checker.getExportsOfModule(provider).some(symbol => symbol === offered)) continue;
      if (star != null) return null;
      star = statement.moduleSpecifier;
    }
    if (star == null) return null;
    return qualify(this.fromModule(star, name, annotation, hops + 1),
      !annotation && ts.isExportDeclaration(star.parent) && star.parent.isTypeOnly);
  }
}

function qualify(value: NavigationImport | null, erased: boolean): NavigationImport | null {
  return value == null || !erased ? value : { ...value, reason: 'A type-only import cannot supply a DI value.' };
}
