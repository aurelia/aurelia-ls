import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { ObjectLiteralExpression } from '../expression/ast.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import type { SourceSpan } from '../expression/source-span.js';
import type { KernelStore } from '../kernel/store.js';
import type { RuntimeBindingExpressionAccessResolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { resourceLocalAuthoredTemplateExpressionParses } from '../template/runtime-resource-ownership.js';
import { checkerPropertySymbol, checkerSymbolValueType } from '../type-system/checker-node-helpers.js';
import { checkerNumberIndexValueType } from '../type-system/checker-related-types.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import { describeAddress, sourceReferenceForParserSpan, sourceReferenceForProjectTsNode, type SemanticSourceReference } from './source-reference.js';

/** Row keys and argument labels are not expression reads. Never rename them
 * as locals or claim structural assignability proves edit equivalence. But a
 * checker-linked key is sufficient to stop a script-only fallback. */
export function* templateStructuralKeys(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, name: string,
  sites: readonly { definitionName: string; resolution: RuntimeBindingExpressionAccessResolution }[],
  owns: (source: SemanticSourceReference | null) => boolean,
) {
  const rows = new Map<object, { key: SemanticSourceReference; definitionName: string }>();
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    for (const parse of resourceLocalAuthoredTemplateExpressionParses(store, resource)) {
      if (parse.result.kind !== ExpressionParseResultKind.IteratorSuccess) continue;
      const { declaration, iterable } = parse.result.ast;
      if (declaration.$kind !== 'ObjectBindingPattern') continue;
      for (const { key, keySpan, value } of declaration.properties) {
        if (key !== name) continue;
        const carrier = describeAddress(store, parse.sourceAddressHandle);
        if (!carrier?.path) continue;
        const source = sourceReferenceForParserSpan(carrier.path, keySpan, 'repeat-key', carrier);
        const definitionName = resource.compilation.definition.name;
        if (value.$kind === 'BindingIdentifier' && value.name.span.start === keySpan.start
          && value.name.span.end === keySpan.end && owns(source)) {
          yield { kind: 'local', source, definitionName } as const;
        }
        rows.set(iterable, { key: source, definitionName });
      }
    }
  }
  for (const { definitionName, resolution } of sites) {
    const node = resolution.occurrence.expression;
    const row = rows.get(node);
    const args = node.$kind === 'CallScope' || node.$kind === 'CallMember' ? node.args : null;
    if (!row && !args?.some(arg => arg.$kind === 'ObjectLiteral')) continue;
    for (const link of resolution.targetLinks) {
      if (link.targetTypeMemberHandle == null) continue;
      const carrier = store.hotDetails.read(TypeSystemHotDetails.TypeMember, link.targetTypeMemberHandle)?.carrier;
      if (!carrier?.valueType) continue;
      const { checker, valueType } = carrier;
      const matches = (symbol: ts.Symbol) => symbol.declarations?.some(declaration => {
        const key = (declaration as ts.NamedDeclaration).name;
        return key != null && owns(sourceReferenceForProjectTsNode(emission.project, key));
      });
      if (row && !args) {
        const reads = (type: ts.Type, owner = checker) => alternatives(type).some(t => {
          const property = checkerPropertySymbol(owner, t, name);
          return property && matches(property);
        });
        if (alternatives(valueType).some(type => {
          const item = checkerNumberIndexValueType(checker, type);
          return item && reads(item);
        }) || carrier.declarations.some(declaration => {
          // TS can choose just the first structurally identical initializer
          // for the array element type. Each record still supplies its own key.
          if (!ts.isPropertyDeclaration(declaration) && !ts.isPropertyAssignment(declaration)) return false;
          const init = declaration.initializer && unwrapExpression(declaration.initializer);
          if (!init || !ts.isArrayLiteralExpression(init)) return false;
          const owner = emission.typeSystem.forSourceFile(declaration.getSourceFile().fileName);
          return init.elements.some(element => {
            const type = owner.readProgramTypeAtLocation(element);
            return type && reads(type, owner.checker);
          });
        })) yield { kind: 'row', source: row.key, definitionName: row.definitionName } as const;
      }
      if (!args) continue;
      const call = describeAddress(store, resolution.nameSourceAddressHandle);
      if (!call?.path) continue;
      for (const signature of valueType.getCallSignatures()) {
        for (const [i, arg] of args.entries()) {
          const param = signature.parameters[i];
          if (!param || arg.$kind !== 'ObjectLiteral') continue;
          const input = checkerSymbolValueType(checker, param);
          if (input) for (const span of argumentKeys(checker, input, arg, name, matches)) {
            yield { kind: 'argument', source: sourceReferenceForParserSpan(call.path, span, 'argument-key', call), definitionName } as const;
          }
        }
      }
    }
  }
}

function alternatives(type: ts.Type) {
  return type.isUnion() ? type.types : [type];
}

function* argumentKeys(
  checker: ts.TypeChecker, type: ts.Type, arg: ObjectLiteralExpression, name: string, matches: (symbol: ts.Symbol) => boolean | undefined,
): Iterable<SourceSpan> {
  for (const [i, key] of arg.keys.entries()) {
    const value = arg.values[i];
    if (key !== name && value?.$kind !== 'ObjectLiteral') continue;
    for (const input of alternatives(type)) {
      const property = checkerPropertySymbol(checker, input, String(key));
      if (!property) continue;
      if (key === name && matches(property)) yield arg.keySpans[i]!;
      if (value?.$kind === 'ObjectLiteral') {
        const nested = checkerSymbolValueType(checker, property);
        if (nested) yield* argumentKeys(checker, nested, value, name, matches);
      }
    }
  }
}
