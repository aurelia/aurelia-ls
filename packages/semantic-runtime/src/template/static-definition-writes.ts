import ts from 'typescript';
import { EvaluationCompletionKind } from '../evaluation/completion.js';
import { StaticConditionalExecution, type StaticEvaluationExecutionTopology } from '../evaluation/execution-topology.js';
import { isStaticInvocationOccurrence, type StaticInvocationOccurrence } from '../evaluation/invocation.js';
import { arrayIndexForPropertyKey } from '../evaluation/enumerable-own-properties.js';
import { evaluationPropertyKeyString } from '../evaluation/operators.js';
import type { EvaluatedProjectSource } from '../evaluation/project-evaluation.js';
import { readStaticOwnProperty } from '../evaluation/property-access.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from '../evaluation/ts-syntax.js';
import { evaluationValueLineageToken } from '../evaluation/value-relation.js';
import { EvaluationBoundaryKind, EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';

// runtime-html CustomElementDefinition.create(def, Type) and
// CustomAttributeDefinition.create merge Type-side arrays and read static
// defaults too. Neither the $au object alone nor *all* static fields suffice.
const metadata = new Set(['$au', 'aliases']);
const shared = ['$au', 'aliases', 'bindables', 'dependencies', 'watches'];
const element = new Set([...shared, 'capture', 'template', 'instructions', 'injectable', 'needsCompile',
  'surrogates', 'containerless', 'shadowOptions', 'hasSlots', 'enhance', 'strict', 'processContent']);
const attribute = new Set([...shared, 'isTemplateController', 'noMultiBindings', 'containerStrategy', 'defaultProperty']);

export function staticDefinitionFields(kind: ResourceDefinitionKind | undefined): ReadonlySet<string> {
  if (kind === ResourceDefinitionKind.CustomElement) return element;
  if (kind === ResourceDefinitionKind.CustomAttribute || kind === ResourceDefinitionKind.TemplateController) return attribute;
  return metadata;
}

interface Header {
  readonly declaration: ts.ClassLikeDeclaration;
  readonly fields: ReadonlySet<string>;
}

/**
 * RC.2 materializes static $au on first use; a post-class AOT patch materializes
 * it at the declaration. Even a field outside the patch (e.g. shadowOptions)
 * can therefore be frozen too early. Join writes to the actual evaluated header
 * and its mutable children, not every class or every array in the module.
 */
export function staticDefinitionWrites() {
  // A shared list can be written between two declarations, in either
  // visitation order. Check the write against each consuming header.
  const headers = new Map<symbol, { value: EvaluationValue; owners: Set<Header> }>();
  const initializers = new Map<ts.SourceFile, Set<ts.SourceFile>>();

  function retain(value: EvaluationValue, header: Header): void {
    const key = evaluationValueLineageToken(value);
    const previous = headers.get(key);
    if (previous) previous.owners.add(header);
    else headers.set(key, { value, owners: new Set([header]) });
  }

  function retainChildren(value: EvaluationValue | undefined, header: Header): void {
    if (!value || headers.get(evaluationValueLineageToken(value))?.owners.has(header)) return;
    if (value.kind === EvaluationValueKind.Array) {
      retain(value, header);
      for (const item of value.elements) retainChildren(item.value, header);
    } else if (value.kind === EvaluationValueKind.Object) {
      retain(value, header);
      for (const property of value.properties.values()) retainChildren(property.value, header);
    }
  }

  // A new outer object can still contain the original bindables array.
  // Stop at classes: arbitrary objects reachable through a constructor
  // are not themselves a reason to block all consumers of that class.
  function exposedHeader(value: EvaluationValue, seen: Set<EvaluationValue>): Header | undefined {
    if (seen.has(value)) return;
    if (value.kind !== EvaluationValueKind.Array && value.kind !== EvaluationValueKind.Object
      && value.kind !== EvaluationValueKind.Class) return;
    const direct = headers.get(evaluationValueLineageToken(value));
    if (direct) return direct.owners.values().next().value;
    if (value.kind === EvaluationValueKind.Class) return;
    seen.add(value);
    for (const child of value.kind === EvaluationValueKind.Array ? value.elements : value.properties.values()) {
      const match = exposedHeader(child.value, seen);
      if (match) return match;
    }
  }

  return {
    add(value: EvaluationValue | null, declaration: ts.ClassLikeDeclaration, fields: ReadonlySet<string>) {
      if (value?.kind !== EvaluationValueKind.Class) return;
      const header = { declaration, fields };
      retain(value, header);
      for (const field of fields) retainChildren(value.properties.get(field)?.value, header);
    },
    // A selected static import from a leaf ESM completes before the
    // importing class. Never infer this from project enumeration order:
    // siblings, forwarding modules and cycles require separate proof.
    imported(importer: ts.SourceFile, producer: ts.SourceFile) {
      if (!ts.isExternalModule(producer) || producer.statements.some(s =>
        ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s)
        || (ts.isExportDeclaration(s) && s.moduleSpecifier != null))) return;
      const previous = initializers.get(importer);
      if (previous) previous.add(producer);
      else initializers.set(importer, new Set([producer]));
    },
    refusal(sources: readonly EvaluatedProjectSource[]): string | undefined {
      if (!headers.size) return;
      for (const { sourceFile, evaluation } of sources) {
        function key(member: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
          if (ts.isPropertyAccessExpression(member)) return member.name.text;
          const argument = unwrapExpression(member.argumentExpression);
          if (ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument)) return argument.text;
          if (!ts.isIdentifier(argument)) return;
          const binding = evaluation.environment.readBinding(argument.text);
          if (!binding || (binding.importTarget ?? binding).mutable || binding.openSeams.length) return;
          return evaluationPropertyKeyString(binding.value) ?? undefined;
        }

        function reference(expression: ts.Expression): EvaluationValue | null {
          const node = unwrapExpression(expression);
          if (ts.isIdentifier(node)) return evaluation.environment.readValue(node.text);
          if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
          const receiver = reference(node.expression);
          const name = key(node);
          if (!receiver || name == null) return null;
          if (receiver.kind === EvaluationValueKind.ModuleNamespace) return receiver.exportEntries.get(name)?.value ?? null;
          if (receiver.kind === EvaluationValueKind.Array) {
            const index = arrayIndexForPropertyKey(name);
            return index == null ? null : receiver.elementAtRuntimeIndex(index)?.value ?? null;
          }
          return readStaticOwnProperty(receiver, name)?.value ?? null;
        }

        function check(value: EvaluationValue | null, target: ts.Node, name?: string): string | undefined {
          const owners = value && headers.get(evaluationValueLineageToken(value))?.owners;
          if (!owners) return;
          for (const { declaration, fields } of owners) {
            if (value.kind === EvaluationValueKind.Class && name != null && !fields.has(name)) continue;
            const owner = declaration.getSourceFile();
            if (owner === sourceFile && target.end <= declaration.end) continue;
            // Only evaluated module statements count as initialization.
            // A potential write in an unresolved lane remains a refusal.
            if (ts.isStatement(target) && initializers.get(owner)?.has(sourceFile)
              && value.node?.getSourceFile() === sourceFile) continue;
            const { line, character } = sourceFile.getLineAndCharacterOfPosition(target.getStart(sourceFile));
            return `A write at ${sourceFile.fileName}:${line + 1}:${character + 1} may change '${declaration.name?.text ?? '(anonymous)'}.$au' after AOT initializes its definition. Set the metadata in the initializer or use JIT.`;
          }
        }

        // Captured at the actual write, before aliases can be rebound. An
        // executed helper's position is that of its calling statement here.
        const writes = evaluation.writes;
        if (writes) {
          for (const [argument, call] of writes.conditionalArguments) {
            const header = headers.get(argument)?.owners.values().next().value;
            if (header) return possibleCallReason(call, header);
          }
          for (const [receiver, sites] of writes.byReceiver) {
            const header = headers.get(receiver);
            if (!header) continue;
            for (const [name, statement] of sites) {
              const refusal = check(header.value, statement, name);
              if (refusal) return refusal;
            }
          }
        }

        // A host or external call may itself perform a write. Use its
        // evaluated arguments, not identifiers re-read after reassignment.
        // Modeled Aurelia register/app calls have their own effects.
        for (const call of possibleInvocations(evaluation.executionTopology)) {
          if (call.completion.kind !== EvaluationCompletionKind.Normal
            || !opaque(call.callee.value) || !opaque(call.completion.value) || knownRead(call)) continue;
          const seen = new Set<EvaluationValue>();
          for (const { value } of call.argumentList.elements) {
            const header = exposedHeader(value, seen);
            if (header) return possibleCallReason(call.node, header);
          }
        }

        function visit(node: ts.Node): string | undefined {
          if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return;
          if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
            // Keep the conservative source check for paths the execution
            // model left open. Never reinterpret an evaluated assignment
            // through a different alias in the final module environment.
            if (typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read && !writes?.hasEvaluatedTarget(node)) {
              const refusal = check(reference(node.expression), node.expression, key(node));
              if (refusal) return refusal;
            }
            if (ts.isCallExpression(node.parent) && node.parent.expression === node && !writes?.hasEvaluatedTarget(node.parent)) {
              const method = key(node);
              if (method && ['splice', 'pop', 'push', 'shift', 'unshift', 'sort', 'reverse', 'copyWithin', 'fill'].includes(method)) {
                const refusal = check(reference(node.expression), node.expression, method);
                if (refusal) return refusal;
              }
              const target = node.parent.arguments[0];
              if (target && method && ['assign', 'defineProperty', 'defineProperties', 'set', 'deleteProperty'].includes(method)
                && ts.isIdentifier(node.expression) && ['Object', 'Reflect'].includes(node.expression.text)) {
                const refusal = check(reference(target), target);
                if (refusal) return refusal;
              }
            }
          }
          return ts.forEachChild(node, visit);
        }
        const refusal = visit(sourceFile);
        if (refusal) return refusal;
      }
    },
  };
}

// A joined ternary retains its calls in separate lanes. Neither lane is
// guaranteed to execute, but either can invalidate the detached definition.
function* possibleInvocations(topology: StaticEvaluationExecutionTopology): Generator<StaticInvocationOccurrence> {
  for (const event of topology.events) {
    if (event instanceof StaticConditionalExecution) {
      yield* possibleInvocations(event.whenTrue);
      yield* possibleInvocations(event.whenFalse);
    } else if (isStaticInvocationOccurrence(event)) yield event;
  }
}

function possibleCallReason(call: ts.CallExpression | ts.NewExpression, header: Header): string {
  const site = call.getSourceFile();
  const { line, character } = site.getLineAndCharacterOfPosition(call.getStart(site));
  return `A call at ${site.fileName}:${line + 1}:${character + 1} may receive mutable metadata for '${header.declaration.name?.text ?? '(anonymous)'}.$au'. Its effects are unknown. Pass only the needed primitive values or use JIT.`;
}

function knownRead(call: StaticInvocationOccurrence): boolean {
  const receiver = call.thisValue?.value;
  if (receiver?.kind !== EvaluationValueKind.BoundaryValue && receiver?.kind !== EvaluationValueKind.BoundaryObject) return false;
  if (receiver.boundaryKind === EvaluationBoundaryKind.HostEnvironment && receiver.path === 'console') {
    return ['debug', 'info', 'log', 'warn', 'error'].includes(call.propertyKey ?? '');
  }
  if (receiver.boundaryKind !== EvaluationBoundaryKind.ExternalModule || call.propertyKey !== 'getDefinition') return false;
  const specifier = receiver.node;
  if (!specifier || !ts.isImportSpecifier(specifier)) return false;
  const resource = specifier.propertyName ?? specifier.name;
  const origin = specifier.parent.parent.parent.moduleSpecifier;
  return (resource.text === 'CustomElement' || resource.text === 'CustomAttribute')
    && ts.isStringLiteral(origin) && (origin.text === 'aurelia' || origin.text === '@aurelia/runtime-html');
}

function opaque(value: EvaluationValue): boolean {
  return value.kind === EvaluationValueKind.Unknown || value.kind === EvaluationValueKind.BoundaryValue
    || value.kind === EvaluationValueKind.BoundaryObject;
}
