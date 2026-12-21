import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { isAssignmentOperator, unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isDefaultLibrarySourceFile, normalizeTypeSystemPath } from '../type-system/source-file-path.js';
import { constantExpression, navigationAssignmentKeys, readString } from './imperative-values.js';

/** In this[key], the symbol for key describes the index, not the service. In {context},
 * the ordinary symbol describes the options property rather than the binding supplying its value. */
export function receiverSymbol(
  app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, types: TypeSystemProject, expression: ts.Expression,
): ts.Symbol | null {
  if (ts.isIdentifier(expression) && ts.isShorthandPropertyAssignment(expression.parent)) {
    const property = types.readProgramNode(expression.parent);
    return property ? types.checker.getShorthandAssignmentValueSymbol(property) ?? null : null;
  }
  if (ts.isElementAccessExpression(expression)) {
    const key = readString(app, expression.argumentExpression);
    const type = types.readProgramTypeAtLocation(expression.expression);
    return type && key != null ? checkerPropertySymbol(types.checker, types.checker.getNonNullableType(type), key) : null;
  }
  return types.readProgramSymbolAtLocation(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
}

/** Shared built-in mutation destinations for both service fields and lifecycle arguments. */
export function navigationMutation(
  app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, types: TypeSystemProject, call: ts.CallExpression,
  recordKeys: (target: ts.Expression, keys: readonly string[] | null) => void,
): void {
  const method = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(method) && !ts.isElementAccessExpression(method)) return;
  const object = unwrapExpression(method.expression);
  if (!ts.isIdentifier(object) || object.text !== 'Object' && object.text !== 'Reflect') return;
  const key = ts.isPropertyAccessExpression(method) ? method.name.text
    : readString(app, method.argumentExpression);
  const [target, operand] = call.arguments;
  if (!key || !target || !operand || ts.isSpreadElement(target)) return;
  if (!types.readProgramSymbolAtLocation(object)?.declarations?.some(declaration =>
    isDefaultLibrarySourceFile(normalizeTypeSystemPath(declaration.getSourceFile().fileName)))) return;
  if (object.text === 'Object' && (key === 'assign' || key === 'defineProperties')) {
    for (const bag of key === 'assign' ? call.arguments.slice(1) : [operand]) {
      recordKeys(target, navigationAssignmentKeys(app, bag));
    }
  } else if (key === 'defineProperty' || object.text === 'Reflect' && (key === 'set' || key === 'deleteProperty')) {
    const field = readString(app, operand);
    const destination = key === 'set' ? call.arguments[3] ?? target : target;
    recordKeys(destination, field == null ? null : [field]);
  }
}

interface Write {
  initializer: ts.Expression | null;
  /** A lone constructor assignment to inherited storage can affect only its own instances. */
  readonly constructorOwner?: ts.ClassLikeDeclarationBase;
  repeated: boolean;
}

/** One source scan, not one whole-class scan per listener. A direct, unconditional constructor
 * assignment is the only write that can introduce a receiver; all others can invalidate it. */
export function receiverWrites(
  app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, sources: ReadonlySet<ts.SourceFile>, signal?: AbortSignal,
): Map<ts.Declaration, Write> {
  const writes = new Map<ts.Declaration, Write>();
  visitReceiverWrites(app, sources, (declaration, target) => {
    const initializer = target && constructorAssignment(target);
    // A derived constructor can invalidate a base field, but cannot supply that field to every
    // other instance inheriting a method. Only initialization by the declaring class is proof.
    const owner = initializer && ts.findAncestor(initializer, ts.isClassLike);
    const own = owner && owner === ts.findAncestor(declaration, ts.isClassLike) ? initializer : null;
    const prior = writes.get(declaration);
    if (!prior) writes.set(declaration, {
      initializer: own, constructorOwner: owner && ts.isClassLike(owner) ? owner : undefined, repeated: false,
    });
    else {
      prior.initializer ??= own;
      prior.repeated = true;
    }
  }, signal);
  return writes;
}

/** Follow actual write targets, including computed names and built-in
 * mutators. Only a simple assignment can establish a replacement value. */
export function visitReceiverWrites(
  app: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>, sources: ReadonlySet<ts.SourceFile>,
  observe: (declaration: ts.Declaration, target: ts.Expression | null) => void, signal?: AbortSignal,
): void {
  const admitted = new Map([...sources].map(source => [canonicalTypeSystemPath(source.fileName), source]));
  const scanned = new Set<ts.Type>();
  function add(member: ts.Symbol | null, target: ts.Expression | null, byKey = false) {
    for (const candidate of member?.declarations ?? []) {
      // Another configured checker can import a separate syntax tree for this same authored file.
      // Match the exact node in its owning Program before consulting the declaration-keyed write set.
      const file = candidate.getSourceFile();
      const source = sources.has(file) ? file : admitted.get(canonicalTypeSystemPath(file.fileName));
      if (!source) continue;
      const declaration = source === file ? candidate
        : app.typeSystem.forSourceFile(source.fileName).readProgramDeclaration(candidate);
      if (declaration?.getSourceFile() !== source) continue;
      const name = ts.getNameOfDeclaration(declaration);
      if (byKey && name && ts.isPrivateIdentifier(name)) continue;
      observe(declaration, target);
    }
  }

  for (const source of sources) {
    signal?.throwIfAborted();
    const types = app.typeSystem.forSourceFile(source.fileName);
    // An open key or source bag can supply any ordinary member, but only on the destination
    // object. It cannot reach a #private slot, the source of a copy, or an unrelated namesake.
    function recordKeys(object: ts.Expression, keys: readonly string[] | null, target: ts.Expression | null = null) {
      const base = unwrapExpression(object);
      let value = types.readProgramTypeAtLocation(base);
      if (value && value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
        const origin = constantExpression(app, base);
        if (origin && origin !== base) value = types.readProgramTypeAtLocation(origin);
      }
      if (!value) return;
      const type = types.checker.getNonNullableType(value);
      for (const part of type.isUnion() ? type.types : [type]) {
        if (keys != null) {
          for (const key of keys) add(checkerPropertySymbol(types.checker, part, key), target, true);
        } else if (!scanned.has(part)) {
          scanned.add(part);
          for (const member of types.checker.getPropertiesOfType(part)) add(member, null, true);
        }
      }
    }

    function record(input: ts.Expression): void {
      const target = unwrapExpression(input);
      if (ts.isObjectLiteralExpression(target)) {
        for (const field of target.properties) {
          if (ts.isPropertyAssignment(field)) record(field.initializer);
          if (ts.isShorthandPropertyAssignment(field)) record(field.name);
          if (ts.isSpreadAssignment(field)) record(field.expression);
        }
      } else if (ts.isArrayLiteralExpression(target)) {
        for (const element of target.elements) record(element);
      } else if (ts.isSpreadElement(target)) {
        record(target.expression);
      } else if (ts.isElementAccessExpression(target)) {
        const key = readString(app, target.argumentExpression);
        if (key != null) recordKeys(target.expression, [key], target);
        else if (!ts.isNumericLiteral(target.argumentExpression)) recordKeys(target.expression, null);
      } else {
        const symbol = receiverSymbol(app, types, target);
        if (!symbol && ts.isPropertyAccessExpression(target)) recordKeys(target.expression, [target.name.text]);
        else add(symbol, target);
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) navigationMutation(app, types, node, recordKeys);
      const target = ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind) ? node.left
        : (ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)
          ? node.initializer
        : ts.isDeleteExpression(node) ? node.expression
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
          ? node.operand : null;
      if (target != null) record(target);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

function constructorAssignment(write: ts.Expression): ts.Expression | null {
  if ((!ts.isPropertyAccessExpression(write) && !ts.isElementAccessExpression(write))
    || write.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const assignment = write.parent;
  if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    || !ts.isExpressionStatement(assignment.parent) || !ts.isBlock(assignment.parent.parent)
    || !ts.isConstructorDeclaration(assignment.parent.parent.parent)) return null;
  return assignment.right;
}
