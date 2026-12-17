import path from 'node:path';
import ts from 'typescript';

import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { resolveAliasedSymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

type Api = 'computed' | 'computedFrom' | 'watch';

// Named callbacks in the class overload are selected by MethodsOf<T>,
// independently of the method decorator's WatchableMethod constraint.
function namedWatchCallback(declaration: ts.Declaration): boolean | undefined {
  for (const statement of declaration.getSourceFile().statements) {
    if (!ts.isTypeAliasDeclaration(statement) || statement.name.text !== 'AnyMethod'
      || !ts.isFunctionTypeNode(statement.type)) continue;
    const args = statement.type.parameters[0];
    if (!args?.dotDotDotToken || !args.type || !ts.isArrayTypeNode(args.type)) continue;
    if (args.type.elementType.kind === ts.SyntaxKind.AnyKeyword) return true;
    if (args.type.elementType.kind === ts.SyntaxKind.UnknownKeyword) return false;
  }
  return undefined;
}

function typedWatchParameters(type: ts.Type): boolean | undefined {
  // The other overloads decorate classes, not the method receiving values.
  for (const signature of type.getCallSignatures()) {
    const result = signature.getDeclaration()?.type;
    if (!result || !ts.isTypeReferenceNode(result) || !ts.isIdentifier(result.typeName)
      || result.typeName.text !== 'WatchMethodDecorator') continue;
    const callback = signature.getReturnType().getCallSignatures()[0]?.getDeclaration();
    if (!callback) return undefined;
    const constraint = callback.typeParameters?.[0]?.constraint;
    if (signature.typeParameters?.length === 3 && !constraint) return false;
    if (constraint && ts.isTypeReferenceNode(constraint) && ts.isIdentifier(constraint.typeName)
      && constraint.typeName.text === 'WatchableMethod') return true;
  }
  return undefined;
}

// Read the factory overload, not the result of resolving the user's call.
// An invalid explicit type argument on RC.1 can select a recovery signature
// returning void even though the published factory result was any.
function declarationShape(type: ts.Type, api: Api) {
  const factory = type.getCallSignatures().find(signature => signature.getDeclaration()?.parameters[0]?.dotDotDotToken);
  if (!factory) return null;
  const result = factory.getReturnType();
  if (api === 'computed' && (result.flags & ts.TypeFlags.Any) !== 0) {
    return factory.getDeclaration()?.type?.kind === ts.SyntaxKind.AnyKeyword && !factory.typeParameters?.length
      ? { weak: true, universal: false } : null;
  }
  const signatures = result.getCallSignatures();
  const context = (signature: ts.Signature) => {
    const node = signature.getDeclaration()?.parameters[1]?.type;
    return node && ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) ? node.typeName.text : null;
  };
  const getter = signatures.find(signature => context(signature) === 'ClassGetterDecoratorContext');
  if (!getter) return null;
  if (api === 'computedFrom' && signatures.length === 1 && (getter.getReturnType().flags & ts.TypeFlags.Any) !== 0) {
    return { weak: true, universal: false };
  }
  if (signatures.some(signature => !(signature.getReturnType().flags & ts.TypeFlags.Void))) return null;
  if (api === 'computed' && factory.typeParameters?.length !== 1) return null;
  if (signatures.length === 1) return { weak: false, universal: false };
  return api === 'computed' && signatures.length === 2 && signatures.some(signature => context(signature) === 'ClassMethodDecoratorContext')
    ? { weak: false, universal: true } : null;
}

/** Compare declaration use, not execution or tracking. A compatibility
 * decorator's JS can stay identical while its inferred return type changes. */
export function collectDecoratorTypeSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const owners = new Map<string, Api>();
  for (const edge of selection.packages) {
    if (!edge.manifest || (edge.role !== 'compiler' && edge.role !== 'other')) continue;
    const api = edge.name === '@aurelia/runtime' ? 'computed'
      : edge.name === '@aurelia/compat-v1' ? 'computedFrom'
      : edge.name === '@aurelia/runtime-html' ? 'watch' : null;
    if (!api) continue;
    const root = path.dirname(edge.manifest);
    const stem = api === 'computed' ? 'computed-decorators' : api === 'computedFrom' ? 'compat-computed-from' : 'watch';
    owners.set(canonicalTypeSystemPath(path.join(root, 'dist/types', stem + '.d.ts')), api);
    owners.set(canonicalTypeSystemPath(path.join(root, 'src', stem + '.ts')), api);
  }
  if (!owners.size) return [];
  const rows: SemanticFrameworkObservation[] = [];
  const { project } = typeSystem;
  const shapes = new Map<ts.Symbol, ReturnType<typeof declarationShape>>();
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const checker = owner.checker;
    const locals = new Set<string>();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) locals.add(bindings.name.text);
      else for (const member of bindings.elements) locals.add(member.name.text);
    }
    if (!locals.size) continue;
    function inspect(node: ts.CallExpression | ts.TypeQueryNode): void {
      const target = ts.isCallExpression(node) ? node.expression : node.exprName;
      const binding = ts.isPropertyAccessExpression(target) ? target.expression
        : ts.isQualifiedName(target) ? target.left : target;
      if (!ts.isIdentifier(binding) || !locals.has(binding.text)) return;
      const declaration = checker.getSymbolAtLocation(binding)?.declarations?.[0];
      if (!declaration || !(ts.isNamespaceImport(declaration) || ts.isImportSpecifier(declaration))) return;
      if (ts.isCallExpression(node) && (ts.isNamespaceImport(declaration) ? declaration.parent.isTypeOnly
        : declaration.isTypeOnly || declaration.parent.parent.isTypeOnly)) return;
      const name = ts.isPropertyAccessExpression(target) ? target.name : ts.isQualifiedName(target) ? target.right : binding;
      const ref = checker.getSymbolAtLocation(name);
      if (!ref) return;
      const symbol = resolveAliasedSymbol(checker, ref);
      const api = symbol.name;
      if ((api !== 'computed' && api !== 'computedFrom' && api !== 'watch') || !symbol.declarations?.length
        || !symbol.declarations.every(d => ts.isFunctionDeclaration(d)
          && owners.get(canonicalTypeSystemPath(d.getSourceFile().fileName)) === api)) return;

      function record(rule: string, observed: boolean | undefined, previous: string, current: string) {
        const selected = selection.rules.find(row => row.id === rule);
        const known = selected != null && selected.state !== 'unknown'
          && (selected.basis === 'explicit' || observed === (selected.state === 'enabled'));
        rows.push({
          rule, filePath, start: name.getStart(), end: name.end, state: known ? 'known' : 'unknown',
          value: known ? selected.state : 'unknown',
          message: !known ? 'Cannot verify the installed ' + api + ' declaration. Check the resolved types.'
            : selected.state === 'enabled' ? current : previous,
        });
      }
      const call = ts.isCallExpression(node) ? node : null;
      const decorator = call && ts.isDecorator(call.parent) ? call.parent : null;
      if (decorator && project.compilerOptions.optionsForFile(filePath).experimentalDecorators) return;
      if (api === 'watch') {
        if (!call || !decorator) return;
        if (ts.isClassDeclaration(decorator.parent)) {
          const handler = call.arguments[1];
          if (!handler || !ts.isStringLiteralLike(handler)) return;
          const method = checker.getTypeAtLocation(decorator.parent).getProperty(handler.text)?.valueDeclaration;
          if (!method || !ts.isMethodDeclaration(method) || !method.parameters.some(p => p.type != null)) return;
          record('watch-method-types', namedWatchCallback(symbol.declarations[0]!),
            'A named watch callback must accept unknown arguments. Check typed methods under strict function checking.',
            'A named watch callback can declare narrower parameter types. This does not verify the value passed at runtime.');
          return;
        }
        if (!ts.isMethodDeclaration(decorator.parent)) return;
        const selector = call.arguments[0];
        if (!call.typeArguments?.length && (!decorator.parent.parameters.length || !selector
          || !checker.getTypeAtLocation(selector).getCallSignatures().length)) return;
        record('watch-method-types', typedWatchParameters(checker.getTypeOfSymbolAtLocation(symbol, name)),
          'The watch method decorator uses a separate callback type constrained by unknown arguments.',
          'The watch method decorator checks callback parameters against the observed value and view-model types.');
        return;
      }

      // A regular getter decorator consumes neither the wrapper result nor
      // the new method overload. Keep it out of the declaration inventory.
      if (decorator && (api === 'computedFrom' || (!call?.typeArguments && !ts.isMethodDeclaration(decorator.parent)))) return;
      if (call && (call.arguments.some(ts.isSpreadElement)
        || (call.arguments.length > 1 && !call.arguments.every(ts.isStringLiteralLike)))) return;

      if (!shapes.has(symbol)) shapes.set(symbol, declarationShape(checker.getTypeOfSymbolAtLocation(symbol, name), api));
      const shape = shapes.get(symbol);
      if (api === 'computedFrom') {
        record('compat-computed-from-types', shape?.weak,
          'The getter decorator returned by computedFrom has a void result.',
          'The getter decorator returned by computedFrom has an any result. Check callers that rely on it.');
        return;
      }
      if (call?.typeArguments?.length && call.arguments.every(ts.isStringLiteralLike)) {
        record('computed-decorator-types', shape?.weak,
          'The dependency-name overload of computed accepts a type argument.',
          'The dependency-name overload of computed has no type parameter. Check explicit type arguments.');
      } else {
        record('computed-decorator-types', shape?.weak,
          'The computed factory returns a typed decorator.',
          'The computed factory returns any. TypeScript can miss mistakes in its use.');
      }
      if (!decorator || ts.isMethodDeclaration(decorator.parent)) {
        record('computed-universal-types', shape?.universal,
          'The factory result has no explicit method-decorator signature.',
          'The factory result declares both getter and method decorator signatures.');
      }
    }
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) || ts.isTypeQueryNode(node)) inspect(node);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}
