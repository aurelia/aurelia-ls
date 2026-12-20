import ts from 'typescript';
import { staticBindingNames } from './binding-patterns.js';
import { EvaluationBindingState, type ModuleEnvironmentRecord } from './environment.js';
import { arrayIndexForPropertyKey } from './enumerable-own-properties.js';
import { openConditionalCollectionWrite } from './keyed-collection-operations.js';
import { readStaticPrimitiveLiteral } from './literals.js';
import type { EvaluationOpenSeam } from './seams.js';
import { openArrayWrite, readStaticOwnProperty } from './property-access.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from './ts-syntax.js';
import {
  EvaluationBigIntValue,
  EvaluationUndefined,
  EvaluationValueKind,
  isEvaluationLocalPropertyCarrier,
  type EvaluationLocalPropertyCarrier,
  type EvaluationObjectProperty,
  type EvaluationValue,
} from './values.js';

/**
 * An unresolved if does not execute either arm. Direct writes in either
 * can invalidate *retained* properties or collection facts through aliases.
 * Follow local data slots only: never evaluate an operand, getter or callback.
 */
export function openConditionalWrites(
  branch: ts.IfStatement | ts.Expression,
  environment: ModuleEnvironmentRecord,
  openProperty: (owner: EvaluationLocalPropertyCarrier, name: string | null, seams: readonly EvaluationOpenSeam[]) => void,
  pressure: (target: ts.Expression, subject: 'property' | 'collection') => readonly EvaluationOpenSeam[],
  onArgument?: (call: ts.CallExpression, value: EvaluationValue) => void,
): void {
  // Arm-local references only: an assignment can redirect a later direct
  // write without assigning its value in the retained environment.
  type Aliases = Map<string | EvaluationObjectProperty | ts.CallExpression, EvaluationValue | null>;

  function receiverOf(expression: ts.Expression, aliases: Aliases): EvaluationValue | null {
    const node = unwrapExpression(expression);
    if (ts.isIdentifier(node)) {
      const alias = aliases.get(node.text);
      return alias === undefined ? environment.readValue(node.text) : alias;
    }
    if (ts.isCallExpression(node)) return aliases.get(node) ?? null;
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
    const key = memberName(node);
    if (key == null) return null;
    const receiver = receiverOf(node.expression, aliases);
    if (receiver == null) return null;
    if (receiver.kind === EvaluationValueKind.ModuleNamespace) return receiver.exportEntries.get(key)?.value ?? null;
    if (receiver.kind === EvaluationValueKind.Array) {
      const index = arrayIndexForPropertyKey(key);
      return index == null ? null : receiver.elementAtRuntimeIndex(index)?.value ?? null;
    }
    if (!isEvaluationLocalPropertyCarrier(receiver)) return null;
    const property = readStaticOwnProperty(receiver, key);
    if (!property || (property.node && ts.isAccessor(property.node))) return null;
    const alias = aliases.get(property);
    return alias === undefined ? property.value : alias;
  }

  function redirect(target: ts.Expression, source: ts.Expression, aliases: Aliases): void {
    const node = unwrapExpression(target);
    if (ts.isIdentifier(node)) {
      aliases.set(node.text, receiverOf(source, aliases));
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = receiverOf(node.expression, aliases);
      const key = memberName(node);
      const slot = owner && key != null && isEvaluationLocalPropertyCarrier(owner) ? owner.properties.get(key) : null;
      if (slot) aliases.set(slot, receiverOf(source, aliases));
    }
  }

  function argument(node: ts.Expression | undefined, aliases: Aliases): EvaluationValue | null {
    if (!node) return EvaluationUndefined;
    const value = unwrapExpression(node);
    if (ts.isBigIntLiteral(value)) return new EvaluationBigIntValue(value.text, value);
    if (!ts.isIdentifier(value)) return readStaticPrimitiveLiteral(value);
    if (aliases.has(value.text)) return null;
    const binding = environment.readBinding(value.text);
    if (!binding && value.text === 'undefined') return EvaluationUndefined;
    // Do not assume mutable locals or live imported cells kept their value in this arm.
    return binding?.state === EvaluationBindingState.Initialized && !binding.mutable && !binding.importTarget
      ? binding.value
      : null;
  }

  function collectionWrite(call: ts.CallExpression, aliases: Aliases): void {
    const member = unwrapExpression(call.expression);
    if (!ts.isPropertyAccessExpression(member) && !ts.isElementAccessExpression(member)) return;
    const method = memberName(member);
    const receiver = receiverOf(member.expression, aliases);
    if (receiver?.kind === EvaluationValueKind.Array && method != null
      && ['splice', 'pop', 'push', 'shift', 'unshift', 'sort', 'reverse', 'copyWithin', 'fill'].includes(method)) {
      openArrayWrite(receiver, null, pressure(call, 'collection'));
      return;
    }
    if (method !== 'set' && method !== 'add' && method !== 'delete' && method !== 'clear') return;
    if (receiver?.kind !== EvaluationValueKind.Map && receiver?.kind !== EvaluationValueKind.Set) return;
    openConditionalCollectionWrite(
      receiver, method, call,
      method === 'clear' ? null : argument(call.arguments[0], aliases),
      method === 'set' ? argument(call.arguments[1], aliases) : null,
      () => pressure(call, 'collection'),
    );
    if ((method === 'set' && receiver.kind === EvaluationValueKind.Map)
      || (method === 'add' && receiver.kind === EvaluationValueKind.Set)) {
      aliases.set(call, receiver);
    }
  }

  // A fresh object or array isn't itself shared. Its data slots may still
  // expose an existing receiver. Spreading copies the slots, not the owner.
  function argumentsOf(call: ts.CallExpression, aliases: Aliases): void {
    if (!onArgument) return;
    const callee = unwrapExpression(call.expression);
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const receiver = callee.expression.text;
      if (!aliases.has(receiver) && !environment.readBinding(receiver)
        && ((receiver === 'console' && ['debug', 'info', 'log', 'warn', 'error'].includes(callee.name.text))
          || (receiver === 'Object' && callee.name.text === 'keys'))) return;
    }
    const exposed = new Set<EvaluationValue>();
    function exposeSlots(value: EvaluationValue): void {
      if (value.kind !== EvaluationValueKind.Array && value.kind !== EvaluationValueKind.Object) return;
      for (const child of value.kind === EvaluationValueKind.Array ? value.elements : value.properties.values()) {
        exposed.add(child.value);
      }
    }
    function collect(expression: ts.Expression, spread = false): void {
      const node = unwrapExpression(expression);
      if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop)) collect(prop.initializer);
          else if (ts.isShorthandPropertyAssignment(prop)) collect(prop.name);
          else if (ts.isSpreadAssignment(prop)) collect(prop.expression, true);
        }
      } else if (ts.isArrayLiteralExpression(node)) {
        for (const element of node.elements) collect(element);
      } else if (ts.isSpreadElement(node)) collect(node.expression, true);
      else {
        const value = receiverOf(node, aliases);
        if (value && spread) exposeSlots(value);
        else if (value) exposed.add(value);
      }
    }
    for (const argument of call.arguments) collect(argument);
    // Set iteration visits appended slots once, including cyclic inputs.
    for (const value of exposed) {
      onArgument(call, value);
      exposeSlots(value);
    }
  }

  function walk(node: ts.Node, aliases: Aliases): void {
    if (ts.isBlock(node)) {
      const local = new Map(aliases);
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement)) {
          for (const { name } of statement.declarationList.declarations) {
            for (const binding of staticBindingNames(name)) local.set(binding, null);
          }
        } else if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && statement.name) {
          local.set(statement.name.text, null);
        }
      }
      for (const statement of node.statements) walk(statement, local);
      return;
    }
    if (ts.isIfStatement(node)) {
      walk(node.thenStatement, new Map(aliases));
      if (node.elseStatement) walk(node.elseStatement, new Map(aliases));
      return;
    }
    if (ts.isVariableStatement(node)) {
      for (const { name, initializer } of node.declarationList.declarations) {
        if (!initializer) continue;
        walk(initializer, aliases);
        if (ts.isIdentifier(name)) redirect(name, initializer, aliases);
      }
      return;
    }
    if (ts.isExpressionStatement(node)) {
      walk(node.expression, aliases);
      const expression = unwrapExpression(node.expression);
      if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        redirect(expression.left, expression.right, aliases);
      }
      return;
    }
    if (!ts.isExpression(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) {
      const receiver = receiverOf(node.expression, aliases);
      if (receiver && isEvaluationLocalPropertyCarrier(receiver)) {
        openProperty(receiver, memberName(node), pressure(node, 'property'));
      } else if (receiver?.kind === EvaluationValueKind.Array) {
        openArrayWrite(receiver, memberName(node), pressure(node, 'collection'));
      }
    }
    ts.forEachChild(node, child => walk(child, aliases));
    if (ts.isCallExpression(node)) {
      collectionWrite(node, aliases);
      // Capture the argument before a later statement can rebind its name.
      // Neither run the call nor treat the possible escape as an actual write.
      argumentsOf(node, aliases);
    }
  }
  walk(branch, new Map());
}

function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = unwrapExpression(node.argumentExpression);
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : null;
}
