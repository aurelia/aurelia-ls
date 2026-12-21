import ts from 'typescript';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import { checkerLocalSymbol, checkerPropertySymbol, checkerSymbolValueType } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { literalKey } from '../type-system/related-member-keys.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { SemanticSourceReference } from './source-reference.js';

/** Dependency evidence before project editability, overlap and source text checks. */
export interface DependencyOccurrence {
  readonly kind: 'computed' | 'observation';
  readonly source: SemanticSourceReference;
  /** A receiver alone can reserve prepare-rename until the destination is known, but is never a reference. */
  readonly state: 'exact' | 'uncertain' | 'capture' | 'receiver';
  readonly reason?: string;
}

export type DependencyOwner = 'selected' | 'unrelated' | 'ambiguous' | 'unknown';

type Receivers = ReadonlyMap<ts.ClassLikeDeclarationBase, ReadonlySet<ts.ClassLikeDeclarationBase>>;
const receiversByApp = new WeakMap<AureliaAppWorldProjectEmission, Receivers>();

/** One class body can run on multiple concrete instances. Both decorator and service consumers need
 * the base itself and every known descendant. Never carry the graph into another app generation. */
export function dependencyClassOwners(emission: AureliaAppWorldProjectEmission): Receivers {
  const cached = receiversByApp.get(emission);
  if (cached) return cached;
  const owners = new Map<ts.ClassLikeDeclarationBase, Set<ts.ClassLikeDeclarationBase>>();
  function visit(node: ts.Node) {
    if (ts.isClassLike(node)) {
      for (const base of emission.typeSystem.readClassPrototypeChain(node)) {
        const receivers = owners.get(base);
        if (receivers) receivers.add(node);
        else owners.set(base, new Set([base, node]));
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const file of emission.typeSystem.readProjectEditableProgramSourceFiles()) {
    if (!file.isDeclarationFile) visit(file);
  }
  receiversByApp.set(emission, owners);
  return owners;
}

/** Follow values, not the new property symbol introduced by e.g. { deps }. */
export function dependencyBinding(expression: ts.Expression, checker: ts.TypeChecker) {
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  if (!ts.isIdentifier(name)) return;
  const local = ts.isShorthandPropertyAssignment(name.parent) && name.parent.name === name
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : checkerLocalSymbol(checker, name);
  return resolveValueAlias(checker, local)?.valueDeclaration;
}

export function dependencyInitializer(target: ts.Declaration | undefined) {
  if (target && (ts.isVariableDeclaration(target) || ts.isPropertyDeclaration(target)
    || ts.isPropertyAssignment(target) || ts.isParameter(target))) return target.initializer;
}

/** Possible keys for review, not authority to replace a shared declaration or assume the set is closed.
 * A widened annotation can hide a literal initialization; do not execute getters or application code. */
export function dependencyKeyValues(expression: ts.Expression, program: TypeSystemProject): readonly string[] {
  const keys = new Set<string>();
  const seen = new Set<ts.Node>();
  function collect(input: ts.Expression): void {
    const node = unwrapExpression(input);
    if (seen.has(node)) return;
    seen.add(node);
    const literal = literalKey(node);
    if (literal != null) { keys.add(literal); return; }
    const type = program.readProgramTypeAtLocation(node);
    if (type) for (const part of type.isUnion() ? type.types : [type]) {
      if (part.isStringLiteral()) keys.add(part.value);
    }
    if (ts.isConditionalExpression(node)) {
      collect(node.whenTrue);
      collect(node.whenFalse);
    } else if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const value = dependencyInitializer(dependencyBinding(node, program.checker));
      if (value) collect(value);
    }
  }
  collect(expression);
  return [...keys];
}

/**
 * Ask who declares the old member on the actual receiver, including inherited properties. A mixed union
 * isn't edit authority. A wholly opaque value isn't evidence against every other member in the project.
 */
export function memberDependencyOwner(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string,
) {
  const key = (file: string, start: number, end: number) => `${canonicalTypeSystemPath(file)}:${start}:${end}`;
  const selected = new Set<string>();
  const host = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, target);
  if (host && target.start != null && target.end != null) selected.add(key(host, target.start, target.end));
  for (const site of family?.references ?? []) {
    if (site.isDeclaration && site.text === oldName) selected.add(key(site.fileName, site.start, site.end));
  }
  return (receiver: ts.Type, checker = emission.typeSystem.checker): DependencyOwner => {
    let found = false;
    let other = false;
    let unknown = false;
    for (const type of receiver.isUnion() ? receiver.types : [receiver]) {
      if (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) continue;
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) { unknown = true; continue; }
      const property = checkerPropertySymbol(checker, type, oldName);
      if (property == null) { other = true; continue; }
      const declarations = property.declarations;
      if (!declarations?.length) { unknown = true; continue; }
      for (const declaration of declarations) {
        const name = ts.getNameOfDeclaration(declaration);
        if (!name) { unknown = true; continue; }
        const file = name.getSourceFile().fileName;
        const start = name.getStart();
        if (selected.has(key(file, start, name.end))
          || ts.isStringLiteralLike(name) && selected.has(key(file, start + 1, name.end - 1))) found = true;
        else other = true;
      }
    }
    return found ? other || unknown ? 'ambiguous' : 'selected' : unknown ? 'unknown' : 'unrelated';
  };
}

/**
 * Both @computed dependencies and IObservation.watch strings use getExpressionObserver. Locate each
 * access on its own receiver, not simply on the object passed to the observer. Spans are offsets in
 * decoded expression text; callers must separately prove the literal's spelling and editability.
 */
export function visitDependencyExpression(
  checker: ts.TypeChecker, receiver: ts.Type, location: ts.Node, text: string,
  owner: (value: ts.Type) => DependencyOwner,
  access: (match: DependencyOwner, property: string, start: number, end: number, unsafe?: string) => void,
  uncertain: (message: string) => void, rootOwner: DependencyOwner = owner(receiver),
): void {
  const parsed = new ExpressionParser().parse(text, 'IsProperty');
  const involved = rootOwner === 'selected' || rootOwner === 'ambiguous';
  if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess) {
    if (involved) uncertain('Check the incomplete observation expression before renaming.');
    return;
  }
  function memberType(type: ts.Type | undefined, property: string): ts.Type | undefined {
    if (!type) return;
    const object = checker.getNonNullableType(type);
    const symbol = checkerPropertySymbol(checker, object, property);
    if (symbol) return checkerSymbolValueType(checker, symbol, location) ?? undefined;
    // A named tuple position wins over the wider numeric index. A string dictionary, in contrast,
    // can supply the next receiver even though there is no declaration named by this particular key.
    return (/^(?:0|[1-9]\d*)$/.test(property) ? object.getNumberIndexType() : undefined) ?? object.getStringIndexType();
  }
  function result(type: ts.Type | undefined): ts.Type | undefined {
    const signatures = type && checker.getNonNullableType(type).getCallSignatures();
    return signatures?.length === 1 ? signatures[0]!.getReturnType() : undefined;
  }
  // Keep the alternatives separate: forming a TypeScript union with an
  // opaque branch can erase the one receiver known to use this member.
  function values(node: ExpressionAstNode): (ts.Type | undefined)[] {
    switch (node.$kind) {
      case 'AccessScope': return [node.ancestor === 0 ? memberType(receiver, node.name.name) : undefined];
      case 'AccessThis': return [node.ancestor === 0 ? receiver : undefined];
      case 'AccessMember': return values(node.object).map(type => memberType(type, node.name.name));
      case 'CallScope': return [node.ancestor === 0 ? result(memberType(receiver, node.name.name)) : undefined];
      case 'CallMember': return values(node.object).map(type => result(memberType(type, node.name.name)));
      case 'AccessKeyed': return values(node.object).map(type => {
        if (node.key.$kind === 'PrimitiveLiteral') return memberType(type, String(node.key.value));
        const object = type && checker.getNonNullableType(type);
        return object?.getNumberIndexType() ?? object?.getStringIndexType();
      });
      case 'Paren': return values(node.expression);
      case 'Conditional': return [...values(node.yes), ...values(node.no)];
      case 'Binary':
        if (node.operation === '??' || node.operation === '||' || node.operation === '&&') {
          return [...values(node.left), ...values(node.right)];
        }
    }
    return [undefined];
  }
  const shorthand = new Set<ExpressionAstNode>();
  let unsafe: string | undefined;
  visitExpressionAstNodes(parsed.ast, node => {
    if (node.$kind === 'ObjectLiteral') {
      node.values.forEach((value, i) => {
        const key = node.keySpans[i];
        if (value.$kind === 'AccessScope' && key?.start === value.name.span.start && key.end === value.name.span.end) {
          shorthand.add(value);
        }
      });
    }
    if (node.$kind === 'CallScope' || node.$kind === 'CallMember' || node.$kind === 'CallFunction'
      || node.$kind === 'ArrowFunction' || node.$kind === 'AccessKeyed' && node.key.$kind !== 'PrimitiveLiteral') {
      unsafe = 'Verify the receiver and scope of this computed access before editing the expression.';
    }
  });
  visitExpressionAstNodes(parsed.ast, node => {
    if (node.$kind === 'AccessScope' || node.$kind === 'CallScope') {
      if (involved && node.ancestor === 0) {
        const reason = shorthand.has(node)
          ? `This shorthand also names a payload key. Write '${node.name.name}: ${node.name.name}' before renaming the value.`
          : unsafe;
        access(rootOwner, node.name.name, node.name.span.start, node.name.span.end, reason);
      }
    } else if (node.$kind === 'AccessMember' || node.$kind === 'CallMember' || node.$kind === 'AccessKeyed') {
      const matches = values(node.object).map(type => type ? owner(type) : 'unknown');
      if (!matches.includes('selected') && !matches.includes('ambiguous') && !(involved && matches.includes('unknown'))) return;
      const selected = matches.every(match => match === 'selected') ? 'selected' : 'ambiguous';
      if (node.$kind !== 'AccessKeyed') {
        access(selected, node.name.name, node.name.span.start, node.name.span.end, unsafe);
      } else if (node.key.$kind === 'PrimitiveLiteral' && typeof node.key.value === 'string') {
        access(selected, node.key.value, node.key.span.start + 1, node.key.span.end - 1, unsafe);
      } else if (node.key.$kind !== 'PrimitiveLiteral') {
        uncertain('Check the computed property key in this observation expression.');
      }
    }
  });
}

/** Function dependencies are TypeScript, not expression strings. A typed selector already covered by
 * the checker must never generate a second edit. Locate only missing accesses on the observed value. */
export function visitDependencySelector(
  program: TypeSystemProject, fn: ts.FunctionLikeDeclaration, owner: (value: ts.Type) => DependencyOwner,
  involved: boolean, family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
  unsupported: (node: ts.Node) => void, potential?: (node: ts.Node) => void,
): void {
  const parameter = fn.parameters.find(p => !ts.isIdentifier(p.name) || p.name.text !== 'this');
  function relevant(node: ts.Node, seen = new Set<ts.Node>()): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    const type = program.readProgramTypeAtLocation(node);
    const match = type ? owner(type) : 'unknown';
    if (match === 'selected' || match === 'ambiguous') return true;
    if (ts.isIdentifier(node)) {
      const declaration = program.readProgramSymbolAtLocation(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
        && (declaration.parent.flags & ts.NodeFlags.Const)) return relevant(declaration.initializer, seen);
      return match === 'unknown' && involved && declaration === parameter && !!parameter;
    }
    if (ts.isExpression(node)) {
      const value = unwrapExpression(node);
      if (value !== node) return relevant(value, seen);
    }
    if (match !== 'unknown') return false;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return relevant(node.expression, seen);
    return involved && (node.kind === ts.SyntaxKind.ThisKeyword || node === parameter || node.parent === parameter);
  }
  function inspect(receiver: ts.Node, key: ts.Node, name: string | null) {
    if (!relevant(receiver)) return;
    if (name != null && name !== oldName && name !== newName) {
      potential?.(key);
      return;
    }
    const start = key.getStart() + Number(ts.isStringLiteralLike(key));
    if (name === oldName && family?.references.some(site => site.start === start && site.text === name
      && canonicalTypeSystemPath(site.fileName) === canonicalTypeSystemPath(key.getSourceFile().fileName))) return;
    unsupported(key);
  }
  function keyed(receiver: ts.Node, key: ts.Expression) {
    if (ts.isNumericLiteral(key)) return;
    const type = program.readProgramTypeAtLocation(key);
    inspect(receiver, key, ts.isStringLiteralLike(key) ? key.text : type?.isStringLiteral() ? type.value : null);
  }
  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node)) {
      inspect(node.expression, node.name, node.name.text);
    } else if (ts.isElementAccessExpression(node)) {
      keyed(node.expression, node.argumentExpression);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
      const declaration = node.parent.parent;
      const receiver = ts.isVariableDeclaration(declaration) && declaration.initializer ? declaration.initializer : node.parent;
      const key = node.propertyName ?? node.name;
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) inspect(receiver, key, key.text);
      else if (ts.isComputedPropertyName(key)) keyed(receiver, key.expression);
    }
    ts.forEachChild(node, visit);
  }
  for (const param of fn.parameters) visit(param);
  if (fn.body) visit(fn.body);
}
