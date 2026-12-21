import ts from 'typescript';

import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from '../evaluation/ts-syntax.js';
import { hookImplementation } from './lifecycle-hook.js';

type Channel = 'params' | 'next.params';
type Slot = Channel | 'next';
interface HookAuthority {
  declaration(name: ts.Identifier): ts.Declaration | undefined;
  key(expression: ts.Expression): string | null;
  mutation(call: ts.CallExpression, write: (target: ts.Expression, keys: readonly string[] | null) => void): void;
}

interface Token {
  readonly node: ts.Node;
  readonly key: string | null;
}

interface Argument {
  readonly channel: Channel;
  readonly operand: ts.Node;
  readonly keys: Set<string>;
  readonly uses: Token[];
  problem: string | null;
}

/** ComponentAgent calls a view model with (params, next, current, options). An explicitly typed
 * TypeScript "this" is erased; a lifecycle hook object has a different signature and is not a VM. */
export function hookArguments(
  member: NonNullable<ReturnType<typeof hookImplementation>>['member'],
  fn: ts.FunctionLikeDeclaration,
  authority?: HookAuthority,
): readonly Argument[] {
  const bindings = new Map<ts.Declaration | string, Slot>();
  const possibleNodes = new Set<string>();
  const slots = new Map<Channel, Argument>();
  const parameters = fn.parameters.filter(p => !ts.isIdentifier(p.name) || p.name.text !== 'this');
  const role = (name: ts.Identifier) => authority ? authority.declaration(name) : name.text;
  const property = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression) =>
    ts.isPropertyAccessExpression(node) ? node.name : unwrapExpression(node.argumentExpression);
  const nameOf = (token: ts.Expression) => ts.isStringLiteralLike(token) ? token.text : authority?.key(token) ?? null;

  function possibleNode(expression: ts.Expression): boolean {
    const node = unwrapExpression(expression);
    return !authority && ts.isIdentifier(node) && possibleNodes.has(node.text);
  }

  function origin(value: ts.Expression): Slot | null {
    const node = unwrapExpression(value);
    if (ts.isIdentifier(node)) {
      const key = role(node);
      return key && bindings.get(key) || null;
    }
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
    const name = ts.isPropertyAccessExpression(node) ? node.name.text : nameOf(property(node));
    return (name === 'params' || !authority && name == null) && (possibleNode(node.expression) || origin(node.expression) === 'next')
      ? 'next.params' : null;
  }

  function record(slot: Slot, token: ts.Node, key: string | null): void {
    const channel = slot === 'next' ? 'next.params' : slot;
    const argument = slots.get(channel);
    if (!argument) return;
    if (key != null) argument.keys.add(key);
    argument.uses.push({ node: token, key });
  }

  function bind(local: ts.Identifier, declaration: ts.Declaration, slot: Slot, source?: ts.Expression) {
    // A shadow in another scope must not erase a possible cursor hit before the checker can disambiguate it.
    if (!authority && (slot === 'next' || source && possibleNode(source))) {
      possibleNodes.add(local.text);
      if (slot === 'next' && bindings.has(local.text)) return;
    }
    bindings.set(authority ? declaration : local.text, slot);
  }

  function destructure(name: ts.BindingName, slot: Slot): void {
    if (!ts.isObjectBindingPattern(name)) return;
    for (const element of name.elements) {
      if (element.dotDotDotToken) continue;
      const key = element.propertyName ?? element.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) continue;
      if (slot !== 'next') { record(slot, key, key.text); continue; }
      if (key.text !== 'params') continue;
      record('next.params', key, null);
      if (ts.isIdentifier(element.name)) bind(element.name, element, 'next.params');
      else destructure(element.name, 'next.params');
    }
  }

  function parameter(declaration: ts.ParameterDeclaration | undefined, slot: 'params' | 'next') {
    if (!declaration || declaration.dotDotDotToken) return;
    const name = declaration.name;
    const channel = slot === 'params' ? slot : 'next.params';
    const argument: Argument = { channel, operand: name, keys: new Set(), uses: [], problem: null };
    slots.set(channel, argument);
    if (ts.isIdentifier(name)) bind(name, declaration, slot);
    else destructure(name, slot);
  }

  function changed(slot: Slot, bag: boolean) {
    for (const argument of slots.values()) {
      // With query merging disabled the two arguments can share the same record.
      if (bag || slot === argument.channel || slot === 'next' && argument.channel === 'next.params') {
        argument.problem = 'The hook changes this parameter source. Check the original argument before relying on its later value.';
      }
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const slot = origin(node.initializer);
      if (slot) {
        if (ts.isIdentifier(node.name)) bind(node.name, node, slot, node.initializer);
        else destructure(node.name, slot);
      }
    }
    if (ts.isIdentifier(node)) {
      const key = role(node);
      const slot = key && bindings.get(key);
      if (slot && typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) changed(slot, false);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const slot = origin(node.expression);
      if (slot) {
        const token = property(node);
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : nameOf(token);
        if (typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) {
          if (slot !== 'next' || key === 'params' || key == null) changed(slot, slot !== 'next');
        } else if (slot === 'next') {
          if (key === 'params' || !authority && key == null) record('next.params', token, null);
        } else if (key != null || !authority && ts.isIdentifier(token)) {
          record(slot, token, key);
        }
      }
    } else if (ts.isCallExpression(node)) {
      authority?.mutation(node, (target, keys) => {
        const slot = origin(target);
        if (slot && (slot !== 'next' || !keys || keys.includes('params'))) changed(slot, slot !== 'next');
      });
    }
    ts.forEachChild(node, visit);
  }

  parameter(parameters[0], 'params');
  parameter(parameters[1], 'next');
  if (fn.body) visit(fn.body);
  const result: Argument[] = [];
  for (const argument of slots.values()) {
    if (argument.channel === 'next.params' && !argument.uses.length) continue;
    const operand = ts.isIdentifier(argument.operand) ? argument.operand : argument.uses[0]?.node;
    if (!operand) continue;
    if (ts.isIdentifier(argument.operand)) argument.uses.unshift({ node: operand, key: null });
    if (argument.channel === 'params') {
      const name = ts.isBinaryExpression(member) ? unwrapExpression(member.left) : member.name;
      const method = name && ts.isComputedPropertyName(name) ? name.expression
        : name && (ts.isPropertyAccessExpression(name) || ts.isElementAccessExpression(name)) ? property(name) : name;
      if (method) argument.uses.push({ node: method, key: null });
    }
    result.push({ ...argument, operand });
  }
  return result;
}

/** A local namesake can nominate a token, never determine a route owner. */
export function hookCandidates(type: ts.ClassLikeDeclarationBase, accept: (node: ts.Node) => void): void {
  for (const hook of ['canLoad', 'loading'] as const) {
    const implementation = hookImplementation([type], hook);
    if (!implementation?.fn?.body || implementation.fn.asteriskToken) continue;
    for (const slot of hookArguments(implementation.member, implementation.fn)) {
      for (const use of slot.uses) accept(use.node);
    }
  }
}
