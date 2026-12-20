import path from 'node:path';
import ts from 'typescript';

import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { declarationOwners } from './rc-declaration-owner.js';

type Owners = ReturnType<typeof declarationOwners>;
type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function key(node: ts.Node): ts.Identifier | ts.StringLiteralLike | undefined {
  if (ts.isIdentifier(node)) return node;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) return node.name;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression;
}

function leaf(node: ts.Node): string {
  return canonicalTypeSystemPath(node.getSourceFile().fileName);
}

// A caller can use a type-only class in a parameter annotation, but
// cannot instantiate the erased import or call one of its static methods.
function erasedImport(owner: TypeSystemProject, expression: ts.Expression): boolean {
  const root = ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)
    ? expression.expression : expression;
  return ts.isIdentifier(root) && !!owner.readProgramSymbolAtLocation(root)?.declarations?.some(declaration =>
    ts.isImportSpecifier(declaration) ? declaration.isTypeOnly || declaration.parent.parent.isTypeOnly
      : ts.isNamespaceImport(declaration) && declaration.parent.isTypeOnly);
}

function declaredClass(type: ts.Type | null, name: string) {
  const declaration = type?.getSymbol()?.valueDeclaration;
  return declaration && ts.isClassDeclaration(declaration) && declaration.name?.text === name ? declaration : null;
}

function member(owner: TypeSystemProject, access: Access, name: string) {
  const type = owner.readProgramTypeAtLocation(access.expression);
  if (!type) return;
  const declarations = checkerPropertySymbol(owner.checker, owner.checker.getNonNullableType(type), name)?.declarations;
  // The instruction union can repeat the very same inherited declaration.
  // Different declarations on a union are not a single consumer.
  return declarations?.every(item => item === declarations[0]) ? declarations[0] : undefined;
}

function named(type: ts.TypeNode | undefined, name: string): boolean {
  return !!type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === name;
}

function allowsCustomExpression(type: ts.TypeNode | undefined): boolean | undefined {
  if (!type || !ts.isUnionTypeNode(type)) return;
  const has = (name: string) => type.types.some(item => named(item, name));
  if (has('IsBindingBehavior') && has('ForOfStatement')) return has('CustomExpression');
}

function multipleResults(type: ts.TypeNode | undefined): boolean | undefined {
  if (!type || !ts.isUnionTypeNode(type)) return;
  for (const item of type.types) {
    if (named(item, 'RecognizedRoute')) return false;
    if (ts.isArrayTypeNode(item) && named(item.elementType, 'RecognizedRoute')) return true;
  }
}

// Only exposed inference creates this boundary. In particular returning
// component with an explicit V['component'] annotation is a portable control.
function inferredExport(expression: ts.Expression): boolean {
  let fn: ts.Node = expression.parent;
  if (ts.isReturnStatement(fn) && ts.isBlock(fn.parent)) fn = fn.parent.parent;
  if (ts.isFunctionDeclaration(fn)) return !fn.type && !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Export);
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.type) return false;
  const variable = fn.parent;
  return ts.isVariableDeclaration(variable) && !variable.type && ts.isVariableDeclarationList(variable.parent)
    && ts.isVariableStatement(variable.parent.parent)
    && variable.parent.parent.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
}

function declaresTag(source: ts.SourceFile): boolean {
  return source.statements.some(statement => ts.isEnumDeclaration(statement)
    && statement.name.text === 'NavigationInstructionType' && !!(ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export));
}

/** Read the checker's consumer, not every import of a package. A prospective
 * profile is a declaration contract, not a second type check or emit. */
export function collectDeclarationConsumerSites(
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
  divergentDeclarations?: ReadonlySet<string>,
): SemanticFrameworkObservation[] {
  const html = '@aurelia/runtime-html';
  const binding = declarationOwners(selection, html, 'binding/property-binding');
  const attributes = declarationOwners(selection, html, 'resources/custom-attribute');
  const repeats = declarationOwners(selection, html, 'resources/template-controllers/repeat');
  const recognizer = declarationOwners(selection, '@aurelia/route-recognizer', 'index');
  const kernel = declarationOwners(selection, '@aurelia/kernel', 'utilities');
  const instructions = declarationOwners(selection, '@aurelia/router', 'instructions');
  const compiler = declarationOwners(selection, '@aurelia/template-compiler', 'interfaces-template-compiler');
  const hydration = declarationOwners(selection, '@aurelia/template-compiler', 'instructions');
  const visitor = declarationOwners(selection, '@aurelia/expression-parser', 'ast.visitor');
  const ast = declarationOwners(selection, '@aurelia/expression-parser', 'ast');
  const rows: SemanticFrameworkObservation[] = [];

  for (const source of typeSystem.project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(typeSystem.project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const options = owner.program.getCompilerOptions();
    const exact = options.exactOptionalPropertyTypes && (options.strictNullChecks ?? options.strict);
    const predicates = new Set(['isSymbol']);
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) if (item.propertyName?.text === 'isSymbol') predicates.add(item.name.text);
      }
    }

    function emit(
      rule: string, owners: Owners, declaration: ts.Node, site: ts.Node,
      actual: boolean | undefined, previous: string, current: string,
    ) {
      const read = owners.get(leaf(declaration));
      if (!read) return;
      const selected = read(rule);
      if (!selected) return;
      const redirected = selected.basis !== 'explicit' && divergentDeclarations?.has(leaf(declaration));
      const known = !redirected && selected.state !== 'unknown'
        && (selected.basis === 'explicit' || actual === (selected.state === 'enabled'));
      rows.push({
        rule, filePath, start: site.getStart(), end: site.end, state: known ? 'known' : 'unknown',
        value: !known ? 'unknown' : previous === current ? 'unchanged-contract' : selected.state,
        message: redirected ? 'Two copies with the same package version have different declarations. Check which copy TypeScript uses.'
          : !known ? 'Check the resolved declaration and importing package. ' + selected.explanation
          : selected.state === 'enabled' ? current : previous,
      });
    }

    function custom(value: ts.Expression | undefined) {
      const expression = value && declaredClass(owner.readProgramTypeAtLocation(value), 'CustomExpression');
      return expression && ast.has(leaf(expression));
    }

    function bindingUse(access: Access, site: ts.Node) {
      const declaration = member(owner, access, 'ast');
      if (!declaration || !ts.isPropertyDeclaration(declaration)
        || !ts.isClassDeclaration(declaration.parent) || declaration.parent.name?.text !== 'PropertyBinding') return;
      const usage = access.parent;
      const shape = allowsCustomExpression(declaration.type);
      if (ts.isCallExpression(usage) && usage.arguments[0] === access && key(usage.expression)?.text === 'unparse') {
        const method = owner.readProgramResolvedSignature(usage)?.getDeclaration();
        if (!method || !ts.isMethodDeclaration(method) || !ts.isClassDeclaration(method.parent)
          || method.parent.name?.text !== 'Unparser' || !visitor.has(leaf(method)) || erasedImport(owner, usage.expression)) return;
        emit('property-binding-ast-types', binding, declaration, site, shape,
          'The declared PropertyBinding.ast fits Unparser.unparse.',
          'PropertyBinding.ast can include CustomExpression, outside the input declared by Unparser.unparse.');
      } else if (ts.isVariableDeclaration(usage) && usage.type && ts.isTypeReferenceNode(usage.type)) {
        const sink = owner.readProgramAliasedSymbolAtLocation(usage.type.typeName);
        if (sink?.name !== 'IsExpressionOrStatement' || !sink.declarations?.some(item => ast.has(leaf(item)))) return;
        emit('property-binding-ast-types', binding, declaration, site, shape,
          'PropertyBinding.ast is within the declared IsExpressionOrStatement union.',
          'PropertyBinding.ast can include CustomExpression, outside IsExpressionOrStatement.');
      }
      if (ts.isBinaryExpression(usage) && usage.left === access && usage.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && custom(usage.right)) {
        emit('property-binding-ast-types', binding, declaration, site, shape,
          'PropertyBinding.ast does not declare CustomExpression as a writable value.',
          'PropertyBinding.ast includes CustomExpression. This is a type change, not new runtime support.');
      }
    }

    function callUse(call: ts.CallExpression | ts.NewExpression) {
      const site = key(call.expression);
      if (!site) return;
      if (ts.isNewExpression(call)) {
        if (!call.arguments || call.arguments.length < 2 || erasedImport(owner, call.expression)) return;
        const ctor = owner.readProgramResolvedSignature(call)?.getDeclaration();
        if (!ctor || !ts.isConstructorDeclaration(ctor) || !ts.isClassDeclaration(ctor.parent)) return;
        if (ctor.parent.name?.text === 'RecognizedRoute') {
          const second = ctor.parameters[1]?.name;
          const name = second && ts.isIdentifier(second) ? second.text : null;
          emit('recognizer-match-types', recognizer, ctor, site, name === 'path' ? true : name === 'params' ? false : undefined,
            'RecognizedRoute takes the endpoint and parameters.',
            'RecognizedRoute takes a path between the endpoint and parameters. Check positional arguments.');
        } else if (ctor.parent.name?.text === 'PropertyBinding' && custom(call.arguments[3])) {
          emit('property-binding-ast-types', binding, ctor, site, allowsCustomExpression(ctor.parameters[3]?.type),
            'The PropertyBinding constructor excludes CustomExpression from the declared fourth argument.',
            'The PropertyBinding constructor accepts CustomExpression in the declared fourth argument.');
        }
        return;
      }
      if (site.text === 'recognize' && !ts.isExpressionStatement(call.parent)
        && (ts.isPropertyAccessExpression(call.expression) || ts.isElementAccessExpression(call.expression))) {
        const method = owner.readProgramResolvedSignature(call)?.getDeclaration();
        if (method && ts.isMethodDeclaration(method) && ts.isClassDeclaration(method.parent)
          && method.parent.name?.text === 'RouteRecognizer' && member(owner, call.expression, 'recognize') === method) {
          emit('recognizer-match-types', recognizer, method, site, multipleResults(method.type),
            'recognize() returns one RecognizedRoute or null.',
            'recognize() returns a list of matches or null. Reading .endpoint directly can fail on a successful match.');
        }
      } else if (predicates.has(site.text)) {
        const signature = owner.readProgramResolvedSignature(call)?.getDeclaration();
        if (!signature || !ts.isFunctionTypeNode(signature) || !ts.isVariableDeclaration(signature.parent)
          || !ts.isIdentifier(signature.parent.name) || signature.parent.name.text !== 'isSymbol'
          || !ts.isTypePredicateNode(signature.type) || erasedImport(owner, call.expression)) return;
        const kind = signature.type.type?.kind;
        emit('symbol-predicate-types', kernel, signature, site,
          kind === ts.SyntaxKind.SymbolKeyword ? true : kind === ts.SyntaxKind.StringKeyword ? false : undefined,
          'isSymbol narrows to string in the declaration but checks for a symbol at runtime.',
          'isSymbol narrows to symbol, matching the runtime test.');
      } else if (exact && site.text === 'define' && call.arguments[0]) {
        const method = owner.readProgramResolvedSignature(call)?.getDeclaration();
        if (method && ts.isMethodSignature(method) && attributes.has(leaf(method)) && !erasedImport(owner, call.expression)) {
          linkTarget(call.arguments[0], owner.readProgramTypeAtLocation(call.arguments[0]));
        }
      }
    }

    function linkTarget(site: ts.Node, source: ts.Type | null) {
      const declaration = declaredClass(source, 'CustomAttributeDefinition');
      if (!declaration) return;
      const target = declaration.members.find(item => item.name && ts.isIdentifier(item.name) && item.name.text === 'linkTarget');
      emit('attribute-link-target-types', attributes, declaration, site,
        !target ? false : ts.isPropertyDeclaration(target) && !target.questionToken ? true : undefined,
        'There is no linkTarget field on CustomAttributeDefinition.',
        'With exactOptionalPropertyTypes, the present but possibly undefined linkTarget can fail an optional string constraint.');
    }

    function assignment(node: ts.VariableDeclaration) {
      if (!node.type || !node.initializer || !ts.isTypeReferenceNode(node.type)) return;
      const destination = owner.readProgramTypeFromTypeNode(node.type);
      const def = destination?.getSymbol()?.declarations?.[0];
      if (!destination || !def) return;
      if (exact && ts.isInterfaceDeclaration(def) && def.name.text === 'IAttributeComponentDefinition' && compiler.has(leaf(def))) {
        linkTarget(node.initializer, owner.readProgramTypeAtLocation(node.initializer));
      }
      if (!ts.isClassDeclaration(def) || def.name?.text !== 'Repeat' || !repeats.has(leaf(def))) return;
      const input = owner.readProgramTypeAtLocation(node.initializer);
      if (input?.aliasSymbol?.name !== 'Pick' || input.aliasTypeArguments?.[0]?.getSymbol() !== destination.getSymbol()) return;
      let hidden = false;
      for (const property of destination.getProperties()) {
        const declaration = property.valueDeclaration;
        if (declaration && ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Private) hidden = true;
        else if (!input.getProperty(property.name)) return;
      }
      emit('repeat-double-types', repeats, def, node.initializer, hidden,
        'Repeat does not require the class’s private hydration member in this declaration.',
        'Repeat includes a private hydration member. A structural copy of its public members is not a Repeat.');
    }

    function viewport(access: Access, site: ts.Identifier | ts.StringLiteralLike) {
      const tag = site.text === 'type';
      if (!inferredExport(access)) return;
      const field = member(owner, access, tag ? 'type' : 'component');
      if (!field || !instructions.has(leaf(field))) return;
      const declared = declaresTag(field.getSourceFile());
      if (tag && ts.isInterfaceDeclaration(field.parent) && field.parent.name.text === 'ITypedNavigationInstruction') {
        emit('viewport-component-types', instructions, field, site, declared,
          'The inferred tag can reference an unavailable NavigationInstructionType in declaration output.',
          'The inferred tag can reference the public type-only NavigationInstructionType. Check older consumers of the output.');
      } else if (!tag && ts.isClassDeclaration(field.parent) && field.parent.name?.text === 'ViewportInstruction') {
        // The bare component itself still exposes a private alias on both
        // sides, even though its type tag can now be named publicly.
        const message = 'Inferred component output can expose an inaccessible router alias. Check declaration emit even when type checking passes.';
        emit('viewport-component-types', instructions, field, site, declared, message, message);
      }
    }

    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) callUse(node);
      else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const site = key(node);
        if (site?.text === 'ast') bindingUse(node, site);
        if (site && (site.text === 'type' || site.text === 'component')) viewport(node, site);
      } else if (ts.isVariableDeclaration(node)) assignment(node);
      else if (exact && ts.isTypeReferenceNode(node) && node.typeArguments?.[0]) {
        const def = owner.readProgramAliasedSymbolAtLocation(node.typeName)?.declarations?.[0];
        if (def && ts.isInterfaceDeclaration(def) && def.name.text === 'HydrateAttributeInstruction' && hydration.has(leaf(def))) {
          linkTarget(node.typeArguments[0], owner.readProgramTypeFromTypeNode(node.typeArguments[0]));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}
