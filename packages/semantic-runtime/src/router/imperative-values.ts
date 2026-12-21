import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { readStaticSourceLiteralValue } from '../evaluation/expression-reader.js';
import { DefaultStaticEvaluationGuardrails } from '../evaluation/policy.js';
import {
  hasModifier, readPropertyName, TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression,
} from '../evaluation/ts-syntax.js';
import { EvaluationValueKind } from '../evaluation/values.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import { isDefaultLibrarySourceFile, normalizeTypeSystemPath } from '../type-system/source-file-path.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { imperativeOwner } from './imperative-owners.js';
import { isNavigationDataField, isOptionAssignment } from './imperative-selection.js';
import type { ImperativeNavigationValue } from './imperative-types.js';

type Primitive = string | number | boolean;
type Fields = ReadonlyMap<string, ts.Expression>;
type Component = Extract<ImperativeNavigationValue, { kind: 'component' }>;

const targets = ['route', 'component', 'path'] as const;
const instructionFields = new Set<string>([...targets, 'params', 'viewport', 'children', 'recognizedRoute']);

// In Unicode mode a pair matches its code point, not either surrogate. A lone
// surrogate cannot be passed to encodeURIComponent by the path generator.
const loneSurrogate = /[\uD800-\uDFFF]/u;

function unknown(reason: string): ImperativeNavigationValue {
  return { kind: 'unknown', reason };
}

/** A method need never have run. Read only syntax-owned literals and exact value bindings,
 * never an inferred literal type, a representative branch, a getter or a simulated invocation. */
export function readNavigationValue(
  app: AureliaAppWorldProjectEmission,
  expression: ts.Expression,
): ImperativeNavigationValue {
  return new NavigationValueReader(app).instruction(expression, 0);
}

/** A malformed instruction is still observable in a complete call.
 * Do not turn it into a valid standalone value, or evaluate open fields
 * and spreads to decide which arm should win. */
export function readDispatchValue(
  app: AureliaAppWorldProjectEmission, argument: ts.Expression, operation: string,
): ImperativeNavigationValue {
  const ordinary = readNavigationValue(app, argument);
  if (ordinary.kind !== 'unknown') return ordinary;
  const node = unwrapExpression(argument);
  const owner = app.typeSystem.forSourceFile(node.getSourceFile().fileName);
  if (operation === 'generatePath') {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'freeze' && node.arguments.length === 1) {
      const base = node.expression.expression;
      const literal = unwrapExpression(node.arguments[0]!);
      const declaration = owner.readProgramSymbolAtLocation(base)?.valueDeclaration;
      if (ts.isIdentifier(base) && base.text === 'Object' && declaration
        && isDefaultLibrarySourceFile(normalizeTypeSystemPath(declaration.getSourceFile().fileName))
        && ts.isArrayLiteralExpression(literal) && literal.elements.length === 1 && ts.isStringLiteralLike(literal.elements[0]!)) {
        const value = readNavigationValue(app, literal);
        if (value.kind === 'array') return { ...value, frozen: true };
      }
    }
    if (ts.isIdentifier(node)) {
      const binding = owner.readProgramSymbolAtLocation(node)?.valueDeclaration;
      if (binding && ts.isVariableDeclaration(binding) && binding.initializer && ts.isArrayLiteralExpression(unwrapExpression(binding.initializer))) {
        return unknown('This array may be reused. Released routers can overwrite elements during path generation; check the next load with the same array.');
      }
    }
  }
  if (!ts.isObjectLiteralExpression(node) || (operation !== 'load' && operation !== 'generatePath')) return ordinary;
  if (!node.properties.length) return { kind: 'invalid', fault: 'neither' };
  const names = new Map<string, string>();
  for (const property of node.properties) {
    if (!isOptionAssignment(property) || ts.isComputedPropertyName(property.name)) return ordinary;
    const name = readPropertyName(property.name);
    const value = unwrapExpression(property.initializer);
    if (!name || names.has(name)) return ordinary;
    if (name === 'children' && ts.isArrayLiteralExpression(value)) names.set(name, '');
    else if ((name === 'component' || name === 'route' || name === 'path') && ts.isStringLiteralLike(value)
      && !value.isUnterminated && !loneSurrogate.test(value.text)) names.set(name, value.text);
    else return ordinary;
  }
  if (names.size !== 2) return ordinary;
  if (names.has('children')) return names.has('path') ? { kind: 'invalid', fault: 'path-children' } : ordinary;
  return { kind: 'invalid', fault: names.has('path') ? 'path-and-route' : 'both', component: names.get('component') };
}

/** Follow authored constant bindings. An expression returned here is not proof of an evaluated value. */
export function constantExpression(app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, expression: ts.Expression): ts.Expression | null {
  return new NavigationConstantReader(app.typeSystem).expression(expression, 0);
}

export function readString(app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, expression: ts.Expression): string | null {
  const value = new NavigationConstantReader(app.typeSystem).primitive(expression, 0);
  return typeof value === 'string' ? value : null;
}

/** Only a closed own-property list can rule out a receiver overwrite. Reuse the instruction
 * reader's confinement, spread, alias and computed-key checks; do not evaluate the copied values. */
export function navigationAssignmentKeys(app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, input: ts.Expression): readonly string[] | null {
  const reader = new NavigationConstantReader(app.typeSystem);
  const node = reader.expression(input, 0);
  const fields = node && ts.isObjectLiteralExpression(node) ? reader.fields(node, 0) : null;
  return fields && [...fields.keys()];
}

/** Shared authored literals for navigation instructions and getRouteParameters options. */
export class NavigationConstantReader {
  private remaining = DefaultStaticEvaluationGuardrails.maxStatements;

  constructor(private readonly typeSystem: TypeSystemProject) {}

  /** Stop cycles, including cycles through object fields and string concatenation trees. */
  expression(input: ts.Expression, depth: number): ts.Expression | null {
    if (--this.remaining < 0 || depth > DefaultStaticEvaluationGuardrails.maxExpressionDepth) return null;
    const node = unwrapExpression(input);
    if (node.flags & (ts.NodeFlags.ThisNodeHasError | ts.NodeFlags.ThisNodeOrAnySubNodesHasError)) return null;
    if (ts.isConditionalExpression(node)) {
      const condition = this.primitive(node.condition, depth + 1);
      return condition == null ? null : this.expression(condition ? node.whenTrue : node.whenFalse, depth + 1);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = unwrapExpression(node.expression);
      const namespace = ts.isIdentifier(owner) && this.types(owner).readProgramSymbolAtLocation(owner)?.declarations
        ?.some(d => ts.isNamespaceImport(d) && !d.parent.isTypeOnly);
      if (!namespace) {
        const base = this.expression(owner, depth + 1);
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : this.primitive(node.argumentExpression, depth + 1);
        if (base == null || !ts.isObjectLiteralExpression(base) || key == null) return null;
        const field = this.fields(base, depth + 1)?.get(String(key));
        return field == null ? null : this.expression(field, depth + 1);
      }
    } else if (!ts.isIdentifier(node)) {
      return node;
    }
    // Keep an unshadowed undefined through a const alias. It can reset a contextual router
    // when supplied as the context property, but is not a navigation target in its own right.
    if (ts.isIdentifier(node) && node.text === 'undefined'
      && !this.types(node).readProgramSymbolAtLocation(node)?.declarations?.length) return node;
    const binding = this.declaration(node);
    if (binding == null) return null;
    if (ts.isClassDeclaration(binding)) return this.reassigned(binding) ? null : node;
    if (ts.isExportAssignment(binding)) {
      const exported = this.expression(binding.expression, depth + 1);
      return exported != null && !isComposite(exported) ? exported : null;
    }
    if (!ts.isVariableDeclaration(binding) || !ts.isIdentifier(binding.name)
      || !ts.isVariableDeclarationList(binding.parent) || !(binding.parent.flags & ts.NodeFlags.Const)
      || binding.initializer == null) return null;
    const value = this.expression(binding.initializer, depth + 1);
    if (value != null && isComposite(value) && !this.confinedToUse(binding, node)) return null;
    return value;
  }

  private types(node: ts.Node): TypeSystemProject {
    return this.typeSystem.forSourceFile(node.getSourceFile().fileName);
  }

  protected declaration(input: ts.Expression): ts.Declaration | null {
    const types = this.types(input);
    const node = types.readProgramExpression(input);
    if (node == null) return null;
    const checker = types.checker;
    let symbol: ts.Symbol | null | undefined;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = types.readProgramSymbolAtLocation(unwrapExpression(node.expression))?.declarations?.[0];
      if (owner == null || !ts.isNamespaceImport(owner) || owner.parent.isTypeOnly) return null;
      const name = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if (name == null) return null;
      const source = owner.parent.parent.moduleSpecifier;
      const module = types.readProgramSymbolAtLocation(source);
      if (module == null) return null;
      symbol = checker.getExportsOfModule(module).find(candidate => candidate.name === name);
      if (symbol == null || !this.valueExport(types, source, symbol)) return null;
    } else if (ts.isIdentifier(node)) {
      symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : types.readProgramSymbolAtLocation(node);
    }
    // Inspect each import and re-export before unaliasing. A type-only barrel is not a value.
    while (symbol != null && symbol.flags & ts.SymbolFlags.Alias) {
      if (--this.remaining < 0 || symbol.declarations?.length !== 1) return null;
      const alias: ts.Declaration = symbol.declarations[0]!;
      if (ts.isTypeOnlyImportOrExportDeclaration(alias)) return null;
      const source = ts.isImportSpecifier(alias) ? alias.parent.parent.parent.moduleSpecifier
        : ts.isImportClause(alias) ? alias.parent.moduleSpecifier
        : ts.isExportSpecifier(alias) ? alias.parent.parent.moduleSpecifier : null;
      symbol = checker.getImmediateAliasedSymbol(symbol);
      if (source != null && (symbol == null || !this.valueExport(types, source, symbol))) return null;
    }
    const declaration = symbol?.valueDeclaration;
    if (declaration == null || symbol?.declarations?.length !== 1 || hasModifier(declaration, ts.SyntaxKind.DeclareKeyword)) return null;
    const file = declaration.getSourceFile();
    // The caller can be a shared workspace module in the already-admitted runtime graph.
    // Imported values need their own authored source; never take a dependency's literal type.
    if (file.isDeclarationFile) return null;
    if (file === node.getSourceFile()) return declaration;
    // Keep the entire alias walk in the importing Program. Switch to the declaration's
    // own tree before inspecting its initializer, writes or shorthand references.
    const owner = this.types(declaration);
    return owner.isProjectEditableProgramSourceFileByHostPath(file.fileName)
      ? owner.readProgramDeclaration(declaration) : null;
  }

  /** TS can skip an entire export-star chain and hand us the original symbol,
   * even across an erased `export type *`. Follow that concrete path too. */
  private valueExport(types: TypeSystemProject, source: ts.Expression, target: ts.Symbol): boolean {
    const seen = new Set<ts.SourceFile>();
    while (true) {
      const file = types.readProgramSymbolAtLocation(source)?.declarations?.find(ts.isSourceFile);
      if (file == null || file.isDeclarationFile || seen.has(file)) return false;
      if (target.declarations?.some(declaration => declaration.getSourceFile() === file)) return true;
      seen.add(file);
      const candidates = file.statements.filter((statement): statement is ts.ExportDeclaration => {
        if (!ts.isExportDeclaration(statement) || statement.exportClause != null || !statement.moduleSpecifier) return false;
        const module = types.readProgramSymbolAtLocation(statement.moduleSpecifier);
        return module != null && types.checker.getExportsOfModule(module).includes(target);
      });
      if (candidates.length !== 1 || candidates[0]!.isTypeOnly) return false;
      source = candidates[0]!.moduleSpecifier!;
    }
  }

  private reassigned(declaration: ts.ClassDeclaration): boolean {
    const name = declaration.name;
    if (name == null) return false;
    const types = this.types(name);
    const symbol = types.readProgramSymbolAtLocation(name);
    if (symbol == null) return true;
    const write = (node: ts.Node): true | undefined => {
      if (ts.isIdentifier(node) && node !== name && node.text === name.text
        && (typescriptAccessModeForExpression(node) & TypeScriptAccessMode.Write)
        && types.readProgramSymbolAtLocation(node) === symbol) return true;
      return ts.forEachChild(node, write);
    };
    return !!write(declaration.parent);
  }

  /** Const does not freeze a reference. Other uses may mutate it, pass it to unknown code,
   * or supply it to a generator that rewrites an input array. Retain only an unescaped use. */
  private confinedToUse(declaration: ts.VariableDeclaration, use: ts.Expression): boolean {
    const statement = declaration.parent.parent;
    if (declaration.getSourceFile() !== use.getSourceFile() || !ts.isVariableStatement(statement)
      || hasModifier(statement, ts.SyntaxKind.ExportKeyword) || !ts.isIdentifier(declaration.name)) return false;
    const types = this.types(use);
    const binding = types.readProgramSymbolAtLocation(declaration.name);
    if (binding == null) return false;
    const name = declaration.name.text;
    const otherUse = (node: ts.Node): true | undefined => {
      if (ts.isIdentifier(node) && node !== declaration.name && node !== use && node.text === name) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? types.checker.getShorthandAssignmentValueSymbol(node.parent)
          : ts.isExportSpecifier(node.parent) ? types.checker.getExportSpecifierLocalTargetSymbol(node.parent)
          : types.readProgramSymbolAtLocation(node);
        if (symbol === binding) return true;
      }
      return ts.forEachChild(node, otherUse);
    };
    return !otherUse(statement.parent);
  }

  primitive(input: ts.Expression, depth: number): Primitive | null {
    const node = this.expression(input, depth);
    if (node == null || isComposite(node)) return null;
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const { expression, literal } of node.templateSpans) {
        const value = this.primitive(expression, depth + 1);
        if (value == null || literal.isUnterminated) return null;
        text += String(value) + literal.text;
      }
      return text;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const lhs = this.primitive(node.left, depth + 1);
      const rhs = this.primitive(node.right, depth + 1);
      if (lhs == null || rhs == null) return null;
      if (typeof lhs === 'string' || typeof rhs === 'string') return String(lhs) + String(rhs);
      return Number(lhs) + Number(rhs);
    }
    if (ts.isStringLiteralLike(node) && node.isUnterminated) return null;
    const literal = readStaticSourceLiteralValue(node);
    switch (literal?.kind) {
      case EvaluationValueKind.Boolean:
      case EvaluationValueKind.String:
      case EvaluationValueKind.Number: return literal.value;
      default: return null;
    }
  }

  fields(node: ts.ObjectLiteralExpression, depth: number): Fields | null {
    const fields = new Map<string, ts.Expression>();
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const source = this.expression(property.expression, depth + 1);
        if (source == null || !ts.isObjectLiteralExpression(source)) return null;
        const nested = this.fields(source, depth + 1);
        if (nested == null) return null;
        for (const [key, value] of nested) fields.set(key, value);
        continue;
      }
      if (!isNavigationDataField(property)) return null;
      const name = ts.isComputedPropertyName(property.name)
        ? this.primitive(property.name.expression, depth + 1) : readPropertyName(property.name);
      if (name == null || name === '__proto__') return null;
      fields.set(String(name), ts.isPropertyAssignment(property) ? property.initializer : property.name);
    }
    return fields;
  }

}

class NavigationValueReader extends NavigationConstantReader {
  constructor(private readonly app: AureliaAppWorldProjectEmission) { super(app.typeSystem); }

  private component(node: ts.Expression): Component | null {
    // A const alias of CustomElement.define(...) has a converged carrier. Ask
    // about that exact call, not its spelling or another same-named variable.
    if (ts.isCallExpression(node)) {
      const owner = this.app.typeSystem.forSourceFile(node.getSourceFile().fileName);
      const definition = this.app.resourceIndex.lookupByCarrierNode(owner.readEvaluatedNode(node));
      if (definition?.type !== ResourceDefinitionKind.CustomElement) return null;
      return {
        kind: 'component', name: definition.target.localName ?? definition.name,
        identity: definition.target.identityHandle,
      };
    }
    const declaration = ts.isClassExpression(node) ? node : this.declaration(node);
    if (declaration == null || !ts.isClassLike(declaration)) return null;
    const owner = imperativeOwner(this.app, declaration);
    return owner.ownerName == null ? null : { kind: 'component', name: owner.ownerName, identity: owner.ownerIdentity };
  }

  instruction(input: ts.Expression, depth: number): ImperativeNavigationValue {
    const node = this.expression(input, depth);
    if (node == null) return unknown('The instruction is dynamic, shared, or has no stable authored value.');
    if (ts.isArrayLiteralExpression(node)) {
      const items: ImperativeNavigationValue[] = [];
      for (const element of node.elements) {
        if (ts.isOmittedExpression(element)) return unknown('The instruction array contains an empty slot.');
        if (ts.isSpreadElement(element)) {
          const value = this.instruction(element.expression, depth + 1);
          if (value.kind !== 'array') return unknown('The instruction array has a dynamic spread.');
          items.push(...value.items);
        } else items.push(this.instruction(element, depth + 1));
      }
      return { kind: 'array', items };
    }
    if (ts.isObjectLiteralExpression(node)) return this.object(node, depth + 1);
    const text = this.primitive(node, depth);
    if (typeof text === 'string') return loneSurrogate.test(text)
      ? unknown('The instruction contains an unpaired surrogate and may fail URL encoding.')
      : { kind: 'string', value: text };
    return this.component(node) ?? unknown('The navigation target is not a fixed string or component.');
  }

  private object(node: ts.ObjectLiteralExpression, depth: number): ImperativeNavigationValue {
    const fields = this.fields(node, depth);
    if (fields == null) return unknown('The instruction has an unresolved property, accessor, or spread.');
    const slots = targets.filter(key => fields.has(key));
    if (slots.length !== 1) return unknown('Expected exactly one of component, route or path on the instruction.');
    const slot = slots[0]!;
    if ([...fields.keys()].some(key => !instructionFields.has(key))
      || (fields.has('recognizedRoute') && this.expression(fields.get('recognizedRoute')!, depth)?.kind !== ts.SyntaxKind.NullKeyword)) {
      return unknown('Additional instruction fields or a pre-recognized route require review.');
    }
    const viewportInput = fields.get('viewport');
    const viewport = viewportInput == null ? null : this.primitive(viewportInput, depth);
    if (viewportInput != null && typeof viewport !== 'string'
      && this.expression(viewportInput, depth)?.kind !== ts.SyntaxKind.NullKeyword) {
      return unknown('The target viewport is not a fixed string.');
    }
    if (typeof viewport === 'string' && loneSurrogate.test(viewport)) return unknown('The viewport contains an unpaired surrogate.');
    const rawParams = fields.get('params');
    const paramsExpression = rawParams == null ? null : this.expression(rawParams, depth);
    const hasParams = rawParams != null && paramsExpression?.kind !== ts.SyntaxKind.NullKeyword;
    const params = Object.create(null) as Record<string, string>;
    if (hasParams) {
      const values = paramsExpression != null && ts.isObjectLiteralExpression(paramsExpression)
        ? this.fields(paramsExpression, depth + 1) : null;
      if (values == null) return unknown('The navigation parameters are dynamic or shared.');
      for (const [key, entry] of values) {
        const value = this.primitive(entry, depth + 1);
        if (value == null) return unknown('A navigation parameter is unset or not statically known.');
        if (loneSurrogate.test(key) || loneSurrogate.test(String(value))) {
          return unknown('The parameter contains an unpaired surrogate and may fail URL encoding.');
        }
        params[key] = String(value);
      }
    }
    const childInput = fields.get('children');
    const childValue = childInput == null ? null : this.instruction(childInput, depth);
    if (childValue != null && childValue.kind !== 'array') return unknown('Instruction children are not a fixed array.');
    if (slot === 'path' && childInput != null) return unknown('A path instruction cannot carry children in the proposal.');
    const context = {
      // A path object requests substitution by key presence, even for
      // params: null. RC component instructions instead test non-nullity.
      params, hasParams: slot === 'path' ? rawParams != null : hasParams, viewport: typeof viewport === 'string' ? viewport : null,
      children: childValue?.items ?? [], hasChildren: childInput != null,
    };
    const target = this.instruction(fields.get(slot)!, depth);
    if (target.kind === 'string') return { kind: 'object', slot, value: target.value, ...context };
    if (target.kind === 'component' && target.slot == null && slot !== 'path') return { ...target, slot, ...context };
    return unknown('Check the instruction target: it must be a fixed string or a component in the appropriate slot.');
  }
}

function isComposite(node: ts.Expression): boolean {
  return ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node);
}
