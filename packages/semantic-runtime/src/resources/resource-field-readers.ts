import ts from 'typescript';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import { readImportedExportName, readSourceImportBindings, resolveValueAlias } from '../evaluation/import-bindings.js';
import { declarationMatchesFrameworkSource } from '../type-system/framework-declaration-source.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import {
  evaluationAbruptCompletionSummary,
  type EvaluationAbruptCompletion,
} from '../evaluation/completion.js';
import {
  openSeamReasonKindsForEvaluationRead,
  openSeamReasonKindsForEvaluationValue,
  openSeamReasonKindsForEvaluationPressure,
} from '../evaluation/boundary-open-reason.js';
import { staticClassInitializer } from '../evaluation/class-values.js';
import {
  readCallCalleeText,
  unwrapExpression,
} from '../evaluation/ts-syntax.js';
import {
  closedStaticValueMemberValue,
  readStaticValueProperty,
} from '../evaluation/property-access.js';
import {
  authoredStringLiteralNode,
  readStaticStringArrayEntries,
  readStaticStringValue,
  type StaticEvaluationExpressionReader,
} from '../evaluation/expression-reader.js';
import type { EvaluationOpenSeam } from '../evaluation/seams.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import {
  type EvaluationArrayElement,
  type EvaluationArrayValue,
  type EvaluationObjectValue,
  EvaluationValueKind,
} from '../evaluation/values.js';
import {
  AttributePatternObservation,
  ResourceAliasObservation,
} from './resource-observation.js';
import {
  ResourceDefinitionKind,
  readResourceKindFromRuntimeTypeName,
} from './resource-kind.js';

export const RESOURCE_DECORATOR_KIND = new Map<string, ResourceDefinitionKind>([
  ['customElement', ResourceDefinitionKind.CustomElement],
  ['customAttribute', ResourceDefinitionKind.CustomAttribute],
  ['templateController', ResourceDefinitionKind.TemplateController],
  ['valueConverter', ResourceDefinitionKind.ValueConverter],
  ['bindingBehavior', ResourceDefinitionKind.BindingBehavior],
  ['bindingCommand', ResourceDefinitionKind.BindingCommand],
  ['attributePattern', ResourceDefinitionKind.AttributePattern],
]);

export const RESOURCE_DEFINE_RECEIVER_KIND = new Map<string, ResourceDefinitionKind>([
  ['CustomElement', ResourceDefinitionKind.CustomElement],
  ['CustomAttribute', ResourceDefinitionKind.CustomAttribute],
  ['ValueConverter', ResourceDefinitionKind.ValueConverter],
  ['BindingBehavior', ResourceDefinitionKind.BindingBehavior],
  ['BindingCommand', ResourceDefinitionKind.BindingCommand],
]);

export class ResourceFieldRead<TValue> {
  constructor(
    /** Statically visible value, which may coexist with retained open pressure. */
    readonly value: TValue | null,
    /** Source node that best explains this field read. */
    readonly node: ts.Node | null,
    /** Explanation used when the field stayed wholly or partially open. */
    readonly openSummary: string | null,
    /** Machine-readable evaluator causes retained when the field did not close. */
    readonly openReasonKinds: readonly OpenSeamReasonKind[],
    /** Exact authored value token, when this field closed from a directly editable literal. */
    readonly valueNode: ts.Node | null,
  ) {}
}

interface AttributePatternEntriesRead {
  readonly patterns: readonly AttributePatternObservation[];
  readonly open: boolean;
}

interface AttributePatternEntryRead {
  readonly pattern: AttributePatternObservation | null;
  readonly open: boolean;
}

const decoratorModules = new Set(['aurelia', '@aurelia/runtime-html', '@aurelia/template-compiler']);
const decoratorExports = new Set([...RESOURCE_DECORATOR_KIND.keys(), 'bindable', 'alias', 'children', 'slotted']);
const decoratorDeclarationSource = {
  names: decoratorExports,
  packageNames: [...decoratorModules],
  sourcePathFragments: ['/aurelia/packages/runtime-html/', '/aurelia/packages/template-compiler/'],
};
const emptyPathIndex = new Map<string, string>();

const metadataModules = new Set(['aurelia', '@aurelia/runtime-html']);

/** After recognizing an Aurelia decorator, check whether this file's
 * metadata owner also owns that invocation. A local barrel can forward a
 * different package instance even when the checker merges its declarations. */
export function hasMetadataDecoratorOwner(context: ResourceRecognitionContext, decorator: ts.Decorator): boolean {
  const project = context.typeSystem;
  if (!context.metadataOwner || !project
    || project.project.compilerOptions.optionsForFile(decorator.getSourceFile().fileName).experimentalDecorators) return false;
  if (context.metadata?.singleOwner) return true;
  const expression = unwrapExpression(decorator.expression);
  const callee = project.readProgramNode(ts.isCallExpression(expression) ? expression.expression : expression);
  return callee != null && checkerValueImportName(callee, project.checker, metadataModules) != null;
}

export function readDecoratorCalleeName(decorator: ts.Decorator, context: ResourceRecognitionContext): string | null {
  const expression = unwrapExpression(decorator.expression);
  const callee = unwrapExpression(ts.isCallExpression(expression) ? expression.expression : expression);
  const project = context.typeSystem;
  const node = project?.readProgramNode(callee);
  if (project == null || node == null) {
    // npm packages can expose only declarations to the Program while evaluation admits the
    // implementation. On a module-level class the decorator sees that same module's imports.
    const owner = ts.isClassLike(decorator.parent) ? decorator.parent : decorator.parent.parent;
    if (!ts.isClassDeclaration(owner) || !ts.isSourceFile(owner.parent)) return null;
    const bindings = readSourceImportBindings(callee.getSourceFile(), decoratorModules, decoratorExports);
    return readImportedExportName(callee, bindings, decoratorExports);
  }
  const checker = project.checker;
  // A member of a type-only namespace can resolve to a real framework symbol while its receiver is erased.
  const unresolvedReceiver = ts.isPropertyAccessExpression(node)
    && resolveValueAlias(checker, project.readProgramSymbolAtLocation(node.expression)) == null;
  const symbol = unresolvedReceiver ? null : resolveValueAlias(checker, project.readProgramSymbolAtLocation(node));
  // Resolved imports, including paths redirects and re-exports, are owned by the declaring module.
  if (symbol?.declarations?.length) {
    const name = symbol.getName();
    return decoratorExports.has(name) && symbol.declarations.some(declaration =>
      declarationMatchesFrameworkSource(declaration, emptyPathIndex, decoratorDeclarationSource)
      || ts.findAncestor(declaration, parent => ts.isModuleDeclaration(parent) && ts.isStringLiteral(parent.name)
        && decoratorModules.has(parent.name.text)) != null) ? name : null;
  }
  // A source-only app can lack the external declarations while its local value-import
  // binding remains exact. A resolved module missing that export is a different case.
  const direct = checkerValueImportName(node, checker, decoratorModules);
  if (direct == null || !decoratorExports.has(direct)) return null;
  const receiver = ts.isPropertyAccessExpression(node) ? unwrapExpression(node.expression) : node;
  const local = project.readProgramSymbolAtLocation(receiver)?.declarations?.[0];
  const imported = local == null ? null : ts.findAncestor(local, ts.isImportDeclaration);
  if (imported == null || project.readProgramSymbolAtLocation(imported.moduleSpecifier)?.declarations?.length) return null;
  if (!ts.isStringLiteralLike(imported.moduleSpecifier)) return null;
  const moduleName = imported.moduleSpecifier.text;
  const compilerDecorator = direct === 'bindingCommand' || direct === 'attributePattern';
  return moduleName === 'aurelia'
    || (compilerDecorator ? moduleName === '@aurelia/template-compiler' : moduleName === '@aurelia/runtime-html')
    ? direct : null;
}

export function readStaticAuInitializer(
  classNode: ts.ClassLikeDeclarationBase,
  context?: ResourceRecognitionContext,
): ts.Expression | null {
  return staticClassInitializer(classNode, '$au', context?.evaluation.environment);
}

export function readEvaluatedExpressionTarget(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
) {
  return reader.readExpressionTarget(expression);
}

export function readResourceKindField(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
): ResourceFieldRead<ResourceDefinitionKind> {
  const value = reader.readObjectProperty(expression, 'type');
  if (value.value == null) {
    return new ResourceFieldRead<ResourceDefinitionKind>(
      null,
      value.node,
      summaryWithEvaluationRead('Resource definition did not expose a static type field.', value),
      openSeamReasonKindsForEvaluationRead(value),
      null,
    );
  }
  const raw = readStaticStringValue(value.value);
  if (raw == null) {
    return new ResourceFieldRead<ResourceDefinitionKind>(
      null,
      value.node,
      summaryWithEvaluationRead('Resource definition type field did not close to a known string.', value),
      openSeamReasonKindsForEvaluationRead(value),
      null,
    );
  }
  const kind = readResourceKindFromRuntimeTypeName(raw);
  return kind == null
    ? new ResourceFieldRead<ResourceDefinitionKind>(
      null,
      value.node,
      summaryWithEvaluationRead(`Resource definition type '${raw}' is not recognized by this resource reader.`, value),
      openSeamReasonKindsForEvaluationRead(value),
      null,
    )
    : resourceFieldReadWithEvaluationPressure(
        kind,
        value.node,
        null,
        'Resource definition type evaluation remained open.',
        value,
      );
}

export function readResourceNameField(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
  observeInput: (node: ts.Node) => void,
): ResourceFieldRead<string> {
  const current = unwrapExpression(expression);
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
    return new ResourceFieldRead(current.text, current, null, [], current);
  }

  // The string overload is a value contract, not syntax restricted to an inline literal.
  // Keep the referenced initializer as an input, not a directly editable token in this decorator.
  if (ts.isIdentifier(current)) {
    const scalar = reader.evaluateExpression(current);
    if (scalar.value?.kind === EvaluationValueKind.String && scalar.abruptCompletion == null) {
      const literal = scalar.value.node;
      const owner = literal != null && ts.isStringLiteralLike(literal) ? ts.findAncestor(literal, ts.isVariableDeclaration) : undefined;
      if (owner?.initializer != null && (owner.parent.flags & ts.NodeFlags.Const) !== 0
        && unwrapExpression(owner.initializer) === literal) {
        observeInput(owner.initializer);
        return resourceFieldReadWithEvaluationPressure(
          scalar.value.value, literal, null, 'Resource name evaluation remained open.', scalar,
        );
      }
    }
  }

  const value = reader.readObjectProperty(expression, 'name');
  if (value.value == null) {
    return new ResourceFieldRead<string>(
      null,
      value.node,
      summaryWithEvaluationRead('Resource definition did not expose a static name field.', value),
      openSeamReasonKindsForEvaluationRead(value),
      null,
    );
  }
  const name = readStaticStringValue(value.value);
  if (name != null) {
    // The metadata object can select a constant from a third module. Either source can change the name.
    if (value.node != null) observeInput(value.node);
    if (value.value.node != null) observeInput(value.value.node);
  }
  return name == null
    ? new ResourceFieldRead<string>(
      null,
      value.node,
      summaryWithEvaluationRead('Resource definition name did not close to a static string.', value),
      openSeamReasonKindsForEvaluationRead(value),
      null,
    )
    : resourceFieldReadWithEvaluationPressure(
        name,
        value.node,
        authoredStringLiteralNode(value.value, value.value.node, value.node),
        'Resource definition name evaluation remained open.',
        value,
      );
}

export function readResourceAliasesField(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
): ResourceFieldRead<readonly ResourceAliasObservation[]> {
  const value = reader.readObjectProperty(expression, 'aliases');
  if (value.value == null) {
    const reasonKinds = openSeamReasonKindsForEvaluationRead(value);
    return reasonKinds.length === 0
      ? new ResourceFieldRead([], value.node, null, [], null)
      : new ResourceFieldRead<readonly ResourceAliasObservation[]>(
          [],
          value.node,
          summaryWithEvaluationRead('Resource aliases field did not produce a value.', value),
          reasonKinds,
          null,
        );
  }
  if (value.value.kind === EvaluationValueKind.Undefined || value.value.kind === EvaluationValueKind.Null) {
    return resourceFieldReadWithEvaluationPressure(
      [],
      value.node,
      null,
      'Resource aliases evaluation remained open.',
      value,
    );
  }
  const entries = readStaticStringArrayEntries(value.value, value.node);
  if (entries == null) {
    // The array itself can be closed while an element is a boundary
    // value. Preserve that element's cause without guessing any aliases.
    const causes = new Set(openSeamReasonKindsForEvaluationRead(value));
    if (value.value.kind === EvaluationValueKind.Array) {
      for (const element of value.value.elements) {
        for (const cause of openSeamReasonKindsForEvaluationValue(element.value)) causes.add(cause);
      }
    }
    return new ResourceFieldRead(
      [],
      value.node,
      summaryWithEvaluationRead('Resource aliases field did not close to a static string array.', value),
      causes.size ? [...causes] : [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
      null,
    );
  }
  return resourceFieldReadWithEvaluationPressure(
    entries.map((entry) => new ResourceAliasObservation(entry.value, entry.valueNode)),
    value.node,
    null,
    'Resource aliases evaluation remained open.',
    value,
  );
}

export function readTemplateControllerFlag(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
): ResourceFieldRead<boolean> {
  const read = reader.readObjectProperty(expression, 'isTemplateController');
  if (read.value == null) {
    const reasonKinds = openSeamReasonKindsForEvaluationRead(read);
    return reasonKinds.length === 0
      ? new ResourceFieldRead(false, read.node, null, [], null)
      : new ResourceFieldRead<boolean>(
          null,
          read.node,
          summaryWithEvaluationRead('Resource template-controller flag did not produce a value.', read),
          reasonKinds,
          null,
        );
  }
  if (read.value.kind === EvaluationValueKind.Undefined || read.value.kind === EvaluationValueKind.Null) {
    return resourceFieldReadWithEvaluationPressure(
      false,
      read.node,
      null,
      'Resource template-controller flag evaluation remained open.',
      read,
    );
  }
  if (read.value.kind === EvaluationValueKind.Boolean) {
    return resourceFieldReadWithEvaluationPressure(
      read.value.value,
      read.node,
      null,
      'Resource template-controller flag evaluation remained open.',
      read,
    );
  }
  const causes = openSeamReasonKindsForEvaluationRead(read);
  return new ResourceFieldRead<boolean>(
    null,
    read.node,
    summaryWithEvaluationRead('Resource template-controller flag did not close to a boolean.', read),
    causes.length ? causes : [OpenSeamReasonKind.ResourceDefinitionFieldOpen],
    null,
  );
}

export function readAttributePatternEntries(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
): ResourceFieldRead<readonly AttributePatternObservation[]> {
  const result = reader.evaluateExpression(expression);
  const value = result.value;
  if (value == null || value.kind !== EvaluationValueKind.Array) {
    return new ResourceFieldRead(
      [],
      expression,
      summaryWithEvaluationPressure(
        'AttributePattern.create(...) pattern source did not close to an array.',
        result.openSeams,
        result.abruptCompletion,
      ),
      openSeamReasonKindsForEvaluationRead(result),
      null,
    );
  }

  const entries = readAttributePatternArray(value, expression);
  return attributePatternEntriesFieldRead(entries, expression, result.openSeams, result.abruptCompletion);
}

function readAttributePatternArray(
  value: EvaluationArrayValue,
  sourceExpression: ts.Expression,
): AttributePatternEntriesRead {
  const patterns: AttributePatternObservation[] = [];
  let open = value.mayHaveUnknownElements || value.mayHaveUnknownOrder;
  for (const element of value.elements) {
    const entry = readAttributePatternArrayElement(element, sourceExpression);
    open ||= entry.open;
    if (entry.pattern == null) {
      continue;
    }
    patterns.push(entry.pattern);
  }
  return { patterns, open };
}

function readAttributePatternArrayElement(
  element: EvaluationArrayElement,
  sourceExpression: ts.Expression,
): AttributePatternEntryRead {
  if (element.value.kind !== EvaluationValueKind.Object) {
    return { pattern: null, open: true };
  }

  const pattern = attributePatternObservationFromObject(
    element.value,
    element.expression ?? sourceExpression,
  );
  if (pattern == null) {
    return { pattern: null, open: true };
  }

  return {
    pattern,
    open: false,
  };
}

function attributePatternObservationFromObject(
  value: EvaluationObjectValue,
  sourceExpression: ts.Expression,
): AttributePatternObservation | null {
  const patternRead = readStaticValueProperty(value, 'pattern', sourceExpression);
  const symbolsRead = readStaticValueProperty(value, 'symbols', sourceExpression);
  const patternValue = closedStaticValueMemberValue(patternRead);
  const symbolsValue = closedStaticValueMemberValue(symbolsRead);
  if (patternValue == null || symbolsValue == null) {
    return null;
  }
  const pattern = readStaticStringValue(patternValue);
  const symbols = readStaticStringValue(symbolsValue);
  if (pattern == null || symbols == null) {
    return null;
  }
  const literal = authoredStringLiteralNode(patternValue, patternValue.node, null);
  return new AttributePatternObservation(pattern, symbols, literal?.text === pattern ? literal : null);
}

function attributePatternEntriesFieldRead(
  entries: AttributePatternEntriesRead,
  expression: ts.Expression,
  openSeams: readonly EvaluationOpenSeam[],
  abruptCompletion: EvaluationAbruptCompletion | null,
): ResourceFieldRead<readonly AttributePatternObservation[]> {
  return entries.open
    ? new ResourceFieldRead(
      entries.patterns,
      expression,
      summaryWithEvaluationPressure(
        'AttributePattern.create(...) pattern source has statically visible entries plus open entries.',
        openSeams,
        abruptCompletion,
      ),
      openSeamReasonKindsForEvaluationPressure(openSeams, abruptCompletion),
      null,
    )
    : resourceFieldReadWithEvaluationPressure(
        entries.patterns,
        expression,
        null,
        'AttributePattern.create(...) pattern source evaluation remained open.',
        { openSeams, abruptCompletion },
      );
}

export function readAttributePatternEntry(
  expression: ts.Expression,
  reader: StaticEvaluationExpressionReader,
): ResourceFieldRead<AttributePatternObservation> {
  const result = reader.evaluateExpression(expression);
  const value = result.value;
  if (value == null || value.kind !== EvaluationValueKind.Object) {
    return new ResourceFieldRead<AttributePatternObservation>(
      null,
      expression,
      summaryWithEvaluationRead('Attribute pattern definition did not close to an object.', result),
      openSeamReasonKindsForEvaluationRead(result),
      null,
    );
  }
  const pattern = attributePatternObservationFromObject(value, expression);
  if (pattern == null) {
    return new ResourceFieldRead<AttributePatternObservation>(
      null,
      expression,
      summaryWithEvaluationRead(
        'Attribute pattern definition did not close to static pattern and symbols fields.',
        result,
      ),
      openSeamReasonKindsForEvaluationRead(result),
      null,
    );
  }
  return resourceFieldReadWithEvaluationPressure(
    pattern,
    expression,
    null,
    'Attribute pattern definition evaluation remained open.',
    result,
  );
}

export function readDefineCallKind(
  call: ts.CallExpression,
): ResourceDefinitionKind | null {
  const expression = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'define') {
    return null;
  }
  const receiver = readCallCalleeText(expression.expression)?.split('.').at(-1);
  return receiver == null
    ? null
    : RESOURCE_DEFINE_RECEIVER_KIND.get(receiver) ?? null;
}

export function isAttributePatternCreateCall(
  call: ts.CallExpression,
): boolean {
  const expression = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'create') {
    return false;
  }
  return readCallCalleeText(expression.expression)?.split('.').at(-1) === 'AttributePattern';
}

function summaryWithEvaluationRead(
  summary: string,
  read: {
    readonly openSeams: readonly EvaluationOpenSeam[];
    readonly abruptCompletion: EvaluationAbruptCompletion | null;
  },
): string {
  return summaryWithEvaluationPressure(summary, read.openSeams, read.abruptCompletion);
}

function resourceFieldReadWithEvaluationPressure<TValue>(
  value: TValue,
  node: ts.Node | null,
  valueNode: ts.Node | null,
  summary: string,
  read: {
    readonly openSeams: readonly EvaluationOpenSeam[];
    readonly abruptCompletion: EvaluationAbruptCompletion | null;
  },
): ResourceFieldRead<TValue> {
  const reasonKinds = openSeamReasonKindsForEvaluationPressure(read.openSeams, read.abruptCompletion);
  return new ResourceFieldRead(
    value,
    node,
    reasonKinds.length === 0 ? null : summaryWithEvaluationRead(summary, read),
    reasonKinds,
    valueNode,
  );
}

function summaryWithEvaluationPressure(
  summary: string,
  openSeams: readonly EvaluationOpenSeam[],
  abruptCompletion: EvaluationAbruptCompletion | null,
): string {
  const details = [
    ...openSeams.map((seam) => seam.summary),
    ...(abruptCompletion == null ? [] : [evaluationAbruptCompletionSummary(abruptCompletion)]),
  ];
  if (details.length === 0) {
    return summary;
  }
  return `${summary} Evaluation opened: ${details.join(' ')}`;
}
