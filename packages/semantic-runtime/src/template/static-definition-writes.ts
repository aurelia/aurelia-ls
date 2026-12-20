import ts from 'typescript';
import type { EvaluatedProjectSource } from '../evaluation/project-evaluation.js';
import { readStaticOwnProperty } from '../evaluation/property-access.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from '../evaluation/ts-syntax.js';
import { EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';

/**
 * RC.2 materializes static $au on first use; a post-class AOT patch materializes
 * it at the declaration. Even a field outside the patch (e.g. shadowOptions)
 * can therefore be frozen too early. Join writes to the actual evaluated header
 * and its mutable children, not every class or every array in the module.
 */
export function staticDefinitionWrites() {
  const headers = new Map<EvaluationValue, ts.ClassLikeDeclaration>();

  function retain(value: EvaluationValue | undefined, declaration: ts.ClassLikeDeclaration): void {
    if (!value || headers.has(value)) return;
    if (value.kind === EvaluationValueKind.Array) {
      headers.set(value, declaration);
      for (const element of value.elements) retain(element.value, declaration);
    } else if (value.kind === EvaluationValueKind.Object) {
      headers.set(value, declaration);
      for (const property of value.properties.values()) retain(property.value, declaration);
    }
  }

  return {
    add(value: EvaluationValue | null, declaration: ts.ClassLikeDeclaration) {
      if (value?.kind !== EvaluationValueKind.Class) return;
      headers.set(value, declaration);
      retain(value.properties.get('$au')?.value, declaration);
    },
    refusal(sources: readonly EvaluatedProjectSource[]): string | undefined {
      if (!headers.size) return;
      for (const { sourceFile, evaluation } of sources) {
        function reference(expression: ts.Expression): EvaluationValue | null {
          const node = unwrapExpression(expression);
          if (ts.isIdentifier(node)) return evaluation.environment.readValue(node.text);
          if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
          const receiver = reference(node.expression);
          const name = key(node);
          if (!receiver || name == null) return null;
          if (receiver.kind === EvaluationValueKind.ModuleNamespace) return receiver.exportEntries.get(name)?.value ?? null;
          if (receiver.kind === EvaluationValueKind.Array) return receiver.elementAtRuntimeIndex(Number(name))?.value ?? null;
          return readStaticOwnProperty(receiver, name)?.value ?? null;
        }

        function check(target: ts.Expression, name?: string): string | undefined {
          const value = reference(target);
          if (!value || (value.kind === EvaluationValueKind.Class && name != null && name !== '$au')) return;
          const declaration = headers.get(value);
          if (!declaration || (declaration.getSourceFile() === sourceFile && target.end <= declaration.end)) return;
          const { line, character } = sourceFile.getLineAndCharacterOfPosition(target.getStart(sourceFile));
          return `A write at ${sourceFile.fileName}:${line + 1}:${character + 1} may change '${declaration.name?.text ?? '(anonymous)'}.$au' after AOT initializes its definition. Set the metadata in the initializer or use JIT.`;
        }

        function visit(node: ts.Node): string | undefined {
          if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return;
          if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
            if (typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read || ts.isDeleteExpression(node.parent)) {
              const refusal = check(node.expression, key(node));
              if (refusal) return refusal;
            }
            if (ts.isCallExpression(node.parent) && node.parent.expression === node) {
              const method = key(node);
              if (method && ['splice', 'pop', 'push', 'shift', 'unshift', 'sort', 'reverse', 'copyWithin', 'fill'].includes(method)) {
                const refusal = check(node.expression, method);
                if (refusal) return refusal;
              }
              const target = node.parent.arguments[0];
              if (target && method && ['assign', 'defineProperty', 'defineProperties', 'set', 'deleteProperty'].includes(method)
                && ts.isIdentifier(node.expression) && ['Object', 'Reflect'].includes(node.expression.text)) {
                const refusal = check(target);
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

function key(member: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(member)) return member.name.text;
  const argument = unwrapExpression(member.argumentExpression);
  return ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument) ? argument.text : undefined;
}
