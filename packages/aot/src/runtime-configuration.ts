import { createHash } from 'node:crypto';

import type {
  RuntimeExpressionAstValue,
  TemplateCompilerCompiledHandoffInstructionValue,
} from '@aurelia-ls/semantic-runtime/browser-template';

import {
  type AotRuntimeSpreadCapture,
  type AotRuntimeSpreadPlan,
} from './runtime-spread-plan.js';
import { emitAotJavaScriptValue } from './template-module-emitter.js';

export {
  AOT_COMPILED_DEFINITION_IDENTITY,
  AOT_COMPILED_DEFINITION_IDENTITY_PROTOCOL,
  AOT_RUNTIME_SPREAD_CAPTURE,
  AOT_RUNTIME_SPREAD_CAPTURE_PROTOCOL,
  AOT_RUNTIME_SPREAD_PLAN,
  AOT_RUNTIME_SPREAD_PLAN_PROTOCOL,
  type AotRuntimeSpreadPlan,
  type AotRuntimeSpreadCapture,
  type AotRuntimeSpreadPlanCase,
  type AotRuntimeSpreadTargetDefinitionMatch,
} from './runtime-spread-plan.js';

export const AOT_RUNTIME_CONFIGURATION_PROTOCOL = 'aurelia-aot/runtime-configuration/v3';
export const AOT_RUNTIME_CONFIGURATION_MODULE_PREFIX = 'virtual:aurelia-aot/configuration/';

export type AotRuntimeExpressionType =
  | 'None'
  | 'Interpolation'
  | 'IsIterator'
  | 'IsChainable'
  | 'IsFunction'
  | 'IsProperty'
  | 'IsCustom';

export type AotRuntimeExpressionEntry = {
  readonly source: string;
} & ({
  readonly expressionType: Exclude<AotRuntimeExpressionType, 'Interpolation'>;
  /** The exact framework-shaped AST already projected into the compiled handoff. */
  readonly value: RuntimeExpressionAstValue;
} | {
  readonly expressionType: 'Interpolation';
  /** Undefined records a known source containing no interpolation, not a missing table entry. */
  readonly value: RuntimeExpressionAstValue | undefined;
});

export interface AotRuntimeCoercionOptions {
  readonly enableCoercion: boolean;
  readonly coerceNullish: boolean;
}

/** One public runtime registration value that a generated module can import directly. */
export interface AotRuntimeRegistrationReference {
  readonly moduleSpecifier: string;
  readonly exportName: string;
}

/** Aggregate fallback or exact ordered leaves for one independently residualizable runtime slot. */
export type AotRuntimeRegistrationSelection =
  | {
    readonly kind: 'conservative-group';
    readonly group: AotRuntimeRegistrationReference;
  }
  | {
    readonly kind: 'exact-leaves';
    readonly leaves: readonly AotRuntimeRegistrationReference[];
  };

/** Build-owned registration selections. Semantic-runtime decides whether each slot is closed. */
export interface AotRuntimeRegistrationPlan {
  readonly resources: AotRuntimeRegistrationSelection;
  readonly eventModifier: AotRuntimeRegistrationReference | null;
  readonly renderers: AotRuntimeRegistrationSelection;
}

export type AotRuntimeRegistrationKind =
  | 'coercion'
  | 'expression-parser'
  | 'template-compiler'
  | 'dirty-checker'
  | 'node-observer-locator'
  | 'default-resources'
  | 'event-modifier'
  | 'default-renderers';

/**
 * Default registration order used when semantic-runtime cannot close an independently selectable runtime group.
 * Exact leaf plans retain the same relative family order while omitting families with no required members.
 */
export const AOT_CONSERVATIVE_RUNTIME_REGISTRATION_ORDER: readonly AotRuntimeRegistrationKind[] = [
  'coercion',
  'expression-parser',
  'template-compiler',
  'dirty-checker',
  'node-observer-locator',
  'default-resources',
  'event-modifier',
  'default-renderers',
];

const defaultCoercionOptions: AotRuntimeCoercionOptions = {
  enableCoercion: false,
  coerceNullish: false,
};

const runtimeHtmlRegistration = (exportName: string): AotRuntimeRegistrationReference => ({
  moduleSpecifier: '@aurelia/runtime-html',
  exportName,
});

const conservativeRuntimeRegistrations: AotRuntimeRegistrationPlan = {
  resources: {
    kind: 'conservative-group',
    group: runtimeHtmlRegistration('DefaultResources'),
  },
  eventModifier: runtimeHtmlRegistration('EventModifierRegistration'),
  renderers: {
    kind: 'conservative-group',
    group: runtimeHtmlRegistration('DefaultRenderers'),
  },
};

/** Build-owned inputs for one AOT runtime module. */
export class AotRuntimeConfigurationPlan {
  public readonly registrationOrder: readonly AotRuntimeRegistrationKind[];

  public constructor(
    public readonly expressions: readonly AotRuntimeExpressionEntry[] = [],
    public readonly coercion: AotRuntimeCoercionOptions = defaultCoercionOptions,
    public readonly registrations: AotRuntimeRegistrationPlan = conservativeRuntimeRegistrations,
    /** A standalone configuration has no global absence proof; keep the lookup unless explicitly closed. */
    public readonly spreadLookup = true,
  ) {
    assertDistinctExpressions(expressions);
    this.registrationOrder = registrations === conservativeRuntimeRegistrations
      ? AOT_CONSERVATIVE_RUNTIME_REGISTRATION_ORDER
      : effectiveRuntimeRegistrationOrder(registrations);
  }
}

export interface AotRuntimeConfigurationModuleArtifact {
  readonly protocol: typeof AOT_RUNTIME_CONFIGURATION_PROTOCOL;
  readonly moduleId: `${typeof AOT_RUNTIME_CONFIGURATION_MODULE_PREFIX}${string}`;
  readonly planDigest: string;
  readonly code: string;
  readonly digest: string;
  readonly expressionCount: number;
  readonly spreadLookup: boolean;
  readonly registrationOrder: readonly AotRuntimeRegistrationKind[];
  readonly registrations: AotRuntimeRegistrationPlan;
}

/** Keep the negative contracts even when the app needs no lookup tables. */
class ClosedExpressionParser {
  public parse(source: string, expressionType: AotRuntimeExpressionType): RuntimeExpressionAstValue | undefined {
    throw new Error(
      `AOT expression parser has no precompiled ${expressionType} source ${JSON.stringify(source)}.`,
    );
  }
}

/** A string-only expression service: every admitted runtime request must have an emitted result. */
export class AotExpressionParser extends ClosedExpressionParser {
  readonly #lookup = new Map<AotRuntimeExpressionType, Map<string, RuntimeExpressionAstValue | undefined>>();

  public constructor(entries: readonly AotRuntimeExpressionEntry[]) {
    super();
    for (const entry of entries) {
      let expressions = this.#lookup.get(entry.expressionType);
      if (expressions == null) {
        this.#lookup.set(
          entry.expressionType,
          expressions = new Map<string, RuntimeExpressionAstValue | undefined>(),
        );
      }
      if (expressions.has(entry.source)) {
        throw new Error(
          `AOT expression table contains duplicate ${entry.expressionType} source ${JSON.stringify(entry.source)}.`,
        );
      }
      expressions.set(entry.source, entry.value);
    }
  }

  public override parse(source: string, expressionType: Exclude<AotRuntimeExpressionType, 'Interpolation'>): RuntimeExpressionAstValue;
  public override parse(source: string, expressionType: AotRuntimeExpressionType): RuntimeExpressionAstValue | undefined;
  public override parse(source: string, expressionType: AotRuntimeExpressionType): RuntimeExpressionAstValue | undefined {
    const expressions = this.#lookup.get(expressionType);
    if (expressions == null || !expressions.has(source)) {
      return super.parse(source, expressionType);
    }
    return expressions.get(source);
  }
}

interface AotCompilableDefinition {
  readonly name?: string;
  readonly key?: string;
  readonly template?: unknown;
  needsCompile?: boolean;
}

interface AotSpreadCompileTarget {
  readonly namespaceURI?: string | null;
  readonly localName?: string;
  readonly nodeName?: string;
}

/** Compiler-interface closure for compiler-final definitions and Aurelia's null-template built-ins. */
class ClosedTemplateCompiler {
  public debug = false;
  public resolveResources = true;

  public compile<TDefinition extends AotCompilableDefinition>(definition: TDefinition): TDefinition {
    if (definition.needsCompile === false) return definition;
    if (definition.template == null) {
      definition.needsCompile = false;
      return definition;
    }
    throw new Error(
      `AOT template compiler refused runtime compilation for ${JSON.stringify(definition.name ?? '(anonymous)')}.`,
    );
  }

  public compileSpread(
    requestor: AotCompilableDefinition,
    captures: readonly unknown[],
    _container: unknown,
    _target: AotSpreadCompileTarget,
    _targetDefinition?: AotCompilableDefinition,
  ): TemplateCompilerCompiledHandoffInstructionValue[] {
    if (captures.length === 0) return [];
    throw new Error(
      `AOT template compiler has no precompiled spread plan for ${captures.length} captured attributes on requestor ${JSON.stringify(requestor.name ?? '(anonymous)')} (${JSON.stringify(requestor.key ?? '(no key)')}).`,
    );
  }
}

/** Keep the literal self-contained: the runtime module emits these classes through `Function#toString()`. */
export class AotTemplateCompiler extends ClosedTemplateCompiler {
  public static readonly spreadPlan = Symbol.for('aurelia-aot/runtime-spread-plan/v2');
  public static readonly spreadCapture = Symbol.for('aurelia-aot/runtime-spread-capture/v1');
  public static readonly definitionIdentity = Symbol.for('aurelia-aot/compiled-definition-identity/v1');

  public override compileSpread(
    requestor: AotCompilableDefinition,
    captures: readonly unknown[],
    _container: unknown,
    target: AotSpreadCompileTarget,
    targetDefinition?: AotCompilableDefinition,
  ): TemplateCompilerCompiledHandoffInstructionValue[] {
    if (captures.length === 0) return [];

    const attachedPlan = (captures as unknown as Readonly<Record<symbol, AotRuntimeSpreadPlan | undefined>>)[
      AotTemplateCompiler.spreadPlan
    ];
    const firstCapture = captures[0] as Readonly<Record<symbol, AotRuntimeSpreadCapture | undefined>> | null;
    const plan = attachedPlan ?? firstCapture?.[AotTemplateCompiler.spreadCapture]?.plan;
    if (plan == null) {
      return super.compileSpread(requestor, captures, _container, target, targetDefinition);
    }
    const requestorName = requestor.name ?? null;
    const requestorKey = requestor.key ?? null;
    const captureOrdinals = captures.map((capture) => {
      const origin = (capture as Readonly<Record<symbol, AotRuntimeSpreadCapture | undefined>> | null)?.[
        AotTemplateCompiler.spreadCapture
      ];
      if (origin == null || origin.plan !== plan) {
        throw new Error('AOT template compiler spread captures do not belong to one emitted capture origin.');
      }
      return origin.ordinal;
    });

    const targetNamespaceUri = target.namespaceURI ?? null;
    const targetLocalName = target.localName ?? target.nodeName?.toLowerCase() ?? '';
    const targetDefinitionName = targetDefinition?.name ?? null;
    const targetDefinitionKey = targetDefinition?.key ?? null;
    const requestorDefinitionIdentity = (requestor as Readonly<Record<symbol, string | undefined>>)[
      AotTemplateCompiler.definitionIdentity
    ] ?? null;
    const targetDefinitionIdentity = (targetDefinition as Readonly<Record<symbol, string | undefined>> | undefined)?.[
      AotTemplateCompiler.definitionIdentity
    ] ?? null;
    const matches = plan.filter((candidate) =>
      candidate.captureOrdinals.length === captureOrdinals.length
      && candidate.captureOrdinals.every((ordinal, index) => ordinal === captureOrdinals[index])
      && candidate.requestorName === requestorName
      && candidate.requestorKey === requestorKey
      && candidate.requestorDefinitionIdentity === requestorDefinitionIdentity
      && candidate.targetNamespaceUri === targetNamespaceUri
      && candidate.targetLocalName === targetLocalName
      && (
        candidate.targetDefinitionMatch === 'structural'
          ? targetDefinition == null
          : targetDefinition != null
            && candidate.targetDefinitionIdentity != null
            && candidate.targetDefinitionName === targetDefinitionName
            && candidate.targetDefinitionKey === targetDefinitionKey
            && candidate.targetDefinitionIdentity === targetDefinitionIdentity
      )
    );
    const request = `requestor ${JSON.stringify(requestorName ?? '(anonymous)')} (${JSON.stringify(requestorKey ?? '(no key)')}), target ${JSON.stringify(`${targetNamespaceUri ?? '(no namespace)'}:${targetLocalName || '(anonymous)'}`)}, target definition ${JSON.stringify(targetDefinitionName ?? '(none)')} (${JSON.stringify(targetDefinitionKey ?? '(no key)')})`;
    if (matches.length === 0) {
      throw new Error(`AOT template compiler spread plan has no case for ${request}.`);
    }
    if (matches.length > 1) {
      throw new Error(`AOT template compiler spread plan has ${matches.length} ambiguous cases for ${request}.`);
    }
    return matches[0]!.instructions as TemplateCompilerCompiledHandoffInstructionValue[];
  }
}

interface AotRegistrationContainer {
  register(...registrations: unknown[]): unknown;
}

/** Fixed registration order shared by generated modules and direct DI contract tests. */
export class AotRuntimeConfiguration {
  public constructor(
    public readonly coercionRegistration: unknown,
    public readonly expressionParserRegistration: unknown,
    public readonly templateCompilerRegistration: unknown,
    public readonly dirtyCheckerRegistration: unknown,
    public readonly nodeObserverLocatorRegistration: unknown,
    public readonly resources: readonly unknown[],
    /** Null is the generated-module sentinel for an omitted event modifier registration. */
    public readonly eventModifierRegistration: unknown,
    public readonly renderers: readonly unknown[],
  ) {}

  public register(container: AotRegistrationContainer): unknown {
    if (this.eventModifierRegistration == null) {
      return container.register(
        this.coercionRegistration,
        this.expressionParserRegistration,
        this.templateCompilerRegistration,
        this.dirtyCheckerRegistration,
        this.nodeObserverLocatorRegistration,
        ...this.resources,
        ...this.renderers,
      );
    }
    return container.register(
      this.coercionRegistration,
      this.expressionParserRegistration,
      this.templateCompilerRegistration,
      this.dirtyCheckerRegistration,
      this.nodeObserverLocatorRegistration,
      ...this.resources,
      this.eventModifierRegistration,
      ...this.renderers,
    );
  }
}

/** Emit the browser-side configuration as a build-specific virtual module, not an import of this Node package. */
export class AotRuntimeConfigurationModuleEmitter {
  public emit(plan: AotRuntimeConfigurationPlan): AotRuntimeConfigurationModuleArtifact {
    return emitRuntimeConfiguration(plan, 'standalone');
  }
}

/** A configuration-only carrier must not create the browser facade's global platform at module evaluation. */
export function emitRuntimeConfiguration(
  plan: AotRuntimeConfigurationPlan,
  usage: 'standalone' | 'explicit' | 'facade',
): AotRuntimeConfigurationModuleArtifact {
  const expressions = [...plan.expressions].sort((left, right) =>
    left.expressionType.localeCompare(right.expressionType) || left.source.localeCompare(right.source)
  );
  const expressionValues = expressions.map((entry) => [
    entry.expressionType,
    entry.source,
    entry.value,
  ]);
  const canonicalPlan = emitAotJavaScriptValue({
    ...(usage === 'standalone' ? {} : { usage }),
    coercion: plan.coercion,
    expressions: expressionValues,
    spreadLookup: plan.spreadLookup,
    protocol: AOT_RUNTIME_CONFIGURATION_PROTOCOL,
    registrationOrder: plan.registrationOrder,
    registrations: plan.registrations,
  }, AOT_RUNTIME_CONFIGURATION_MODULE_PREFIX);
  const planHash = createHash('sha256').update(canonicalPlan).digest('hex');
  const planDigest = `sha256:${planHash}`;
  const moduleId = `${AOT_RUNTIME_CONFIGURATION_MODULE_PREFIX}${planHash}` as const;
  const registrationImports = runtimeRegistrationImports(plan.registrations, usage !== 'explicit');
  const services = [
    `Registration.instance(ICoercionConfiguration, ${emitAotJavaScriptValue(plan.coercion, moduleId)})`,
    expressions.length === 0
      ? 'Registration.instance(IExpressionParser, new ClosedExpressionParser())'
      : 'Registration.instance(IExpressionParser, new AotExpressionParser($expressions))',
    plan.spreadLookup
      ? 'Registration.instance(ITemplateCompiler, new AotTemplateCompiler())'
      : 'Registration.instance(ITemplateCompiler, new ClosedTemplateCompiler())',
    'DirtyChecker',
    'NodeObserverLocator',
  ];
  const lines = [
    ...registrationImports.lines,
    '',
    ClosedExpressionParser.toString(),
    ...(expressions.length === 0
      ? ['export { ClosedExpressionParser as AotExpressionParser };']
      : [
          `export ${AotExpressionParser.toString()}`,
          `const $expressions = ${emitAotJavaScriptValue(expressionValues, moduleId)}`,
          '  .map(([expressionType, source, value]) => ({ expressionType, source, value }));',
        ]),
    '',
    ClosedTemplateCompiler.toString(),
    plan.spreadLookup
      ? `export ${AotTemplateCompiler.toString()}`
      : 'export { ClosedTemplateCompiler as AotTemplateCompiler };',
    '',
    `export const aotRuntimeConfigurationProtocol = ${JSON.stringify(AOT_RUNTIME_CONFIGURATION_PROTOCOL)};`,
    `export const aotRuntimeConfigurationPlanDigest = ${JSON.stringify(planDigest)};`,
    '',
    ...(usage === 'standalone'
      ? [
          `export ${AotRuntimeConfiguration.toString()}`,
          'export const AotConfiguration = new AotRuntimeConfiguration(',
          ...services.map(service => `  ${service},`),
          `  ${runtimeRegistrationSelectionExpression(plan.registrations.resources, registrationImports)},`,
          `  ${plan.registrations.eventModifier == null ? 'null' : registrationImports.localNameFor(plan.registrations.eventModifier)},`,
          `  ${runtimeRegistrationSelectionExpression(plan.registrations.renderers, registrationImports)},`,
          ');',
        ]
      : emitApplicationRegistry(plan.registrations, registrationImports, services)),
    '',
    ...(usage === 'explicit' ? [] : emitAotBrowserFacade()),
    '',
    'export default AotConfiguration;',
    '',
  ];
  const code = lines.join('\n');
  return {
    protocol: AOT_RUNTIME_CONFIGURATION_PROTOCOL,
    moduleId,
    planDigest,
    code,
    digest: `sha256:${createHash('sha256').update(code).digest('hex')}`,
    expressionCount: expressions.length,
    spreadLookup: plan.spreadLookup,
    registrationOrder: plan.registrationOrder,
    registrations: plan.registrations,
  };
}

/** Capture registration values once, in semantic order. Only live aggregate arrays need spreading at registration. */
function emitApplicationRegistry(
  plan: AotRuntimeRegistrationPlan,
  imports: RuntimeRegistrationImports,
  services: readonly string[],
): readonly string[] {
  const values = [...services];
  const args = values.map((_, index) => `$r${index}`);
  const append = (value: string, spread = false) => {
    args.push(`${spread ? '...' : ''}$r${values.length}`);
    values.push(value);
  };
  const group = (selection: AotRuntimeRegistrationSelection) => {
    for (const reference of runtimeRegistrationSelectionReferences(selection)) {
      append(imports.localNameFor(reference), selection.kind === 'conservative-group');
    }
  };
  group(plan.resources);
  if (plan.eventModifier != null) append(imports.localNameFor(plan.eventModifier));
  group(plan.renderers);
  return [
    ...values.map((value, index) => `const $r${index} = ${value};`),
    `export const AotConfiguration = { register(container) { return container.register(${args.join(', ')}); } };`,
  ];
}

interface RuntimeRegistrationImports {
  readonly lines: readonly string[];
  localNameFor(reference: AotRuntimeRegistrationReference): string;
}

function runtimeRegistrationImports(plan: AotRuntimeRegistrationPlan, browser: boolean): RuntimeRegistrationImports {
  const fixedBindings = [
    { moduleSpecifier: '@aurelia/kernel', exportName: 'DI', localName: 'DI' },
    { moduleSpecifier: '@aurelia/kernel', exportName: 'Registration', localName: 'Registration' },
    {
      moduleSpecifier: '@aurelia/expression-parser',
      exportName: 'IExpressionParser',
      localName: 'IExpressionParser',
    },
    {
      moduleSpecifier: '@aurelia/platform-browser',
      exportName: 'BrowserPlatform',
      localName: 'BrowserPlatform',
    },
    { moduleSpecifier: '@aurelia/runtime', exportName: 'DirtyChecker', localName: 'DirtyChecker' },
    {
      moduleSpecifier: '@aurelia/runtime',
      exportName: 'ICoercionConfiguration',
      localName: 'ICoercionConfiguration',
    },
    {
      moduleSpecifier: '@aurelia/template-compiler',
      exportName: 'ITemplateCompiler',
      localName: 'ITemplateCompiler',
    },
    {
      moduleSpecifier: '@aurelia/runtime-html',
      exportName: 'Aurelia',
      localName: 'RuntimeHtmlAurelia',
    },
    {
      moduleSpecifier: '@aurelia/runtime-html',
      exportName: 'CustomElement',
      localName: 'CustomElement',
    },
    {
      moduleSpecifier: '@aurelia/runtime-html',
      exportName: 'IPlatform',
      localName: 'IPlatform',
    },
    {
      moduleSpecifier: '@aurelia/runtime-html',
      exportName: 'NodeObserverLocator',
      localName: 'NodeObserverLocator',
    },
  ] as const;
  const references = [
    ...runtimeRegistrationSelectionReferences(plan.resources),
    ...(plan.eventModifier == null ? [] : [plan.eventModifier]),
    ...runtimeRegistrationSelectionReferences(plan.renderers),
  ];
  const uniqueReferences = new Map<string, AotRuntimeRegistrationReference>();
  for (const reference of references) {
    uniqueReferences.set(runtimeRegistrationReferenceKey(reference), reference);
  }

  const orderedReferences = [...uniqueReferences.values()].sort((left, right) =>
    left.moduleSpecifier.localeCompare(right.moduleSpecifier)
    || left.exportName.localeCompare(right.exportName)
  );
  const localNames = new Map<string, string>();
  const bindingsByModule = new Map<string, { exportName: string; localName: string }[]>();
  for (const binding of fixedBindings) {
    if (!browser && ['DI', 'BrowserPlatform', 'RuntimeHtmlAurelia', 'CustomElement', 'IPlatform'].includes(binding.localName)) continue;
    let bindings = bindingsByModule.get(binding.moduleSpecifier);
    if (bindings == null) {
      bindingsByModule.set(binding.moduleSpecifier, bindings = []);
    }
    bindings.push({ exportName: binding.exportName, localName: binding.localName });
    localNames.set(runtimeRegistrationReferenceKey(binding), binding.localName);
  }

  let generatedIndex = 0;
  for (const reference of orderedReferences) {
    const key = runtimeRegistrationReferenceKey(reference);
    if (localNames.has(key)) continue;

    const localName = `$aotRegistration${generatedIndex++}`;
    localNames.set(key, localName);
    let bindings = bindingsByModule.get(reference.moduleSpecifier);
    if (bindings == null) {
      bindingsByModule.set(reference.moduleSpecifier, bindings = []);
    }
    bindings.push({ exportName: reference.exportName, localName });
  }

  const lines = [...bindingsByModule.entries()].map(([moduleSpecifier, bindings]) =>
    `import { ${bindings.map(({ exportName, localName }) =>
      exportName === localName ? exportName : `${exportName} as ${localName}`
    ).join(', ')} } from ${JSON.stringify(moduleSpecifier)};`
  );
  return {
    lines,
    localNameFor(reference) {
      const localName = localNames.get(runtimeRegistrationReferenceKey(reference));
      if (localName == null) {
        throw new Error(
          `AOT runtime registration import is missing ${reference.moduleSpecifier}:${reference.exportName}.`,
        );
      }
      return localName;
    },
  };
}

function runtimeRegistrationSelectionExpression(
  selection: AotRuntimeRegistrationSelection,
  imports: RuntimeRegistrationImports,
): string {
  if (selection.kind === 'conservative-group') {
    return imports.localNameFor(selection.group);
  }
  return `[${selection.leaves.map((leaf) => imports.localNameFor(leaf)).join(', ')}]`;
}

function runtimeRegistrationSelectionReferences(
  selection: AotRuntimeRegistrationSelection,
): readonly AotRuntimeRegistrationReference[] {
  return selection.kind === 'conservative-group' ? [selection.group] : selection.leaves;
}

function runtimeRegistrationReferenceKey(reference: AotRuntimeRegistrationReference): string {
  return `${reference.moduleSpecifier}\0${reference.exportName}`;
}

function effectiveRuntimeRegistrationOrder(
  plan: AotRuntimeRegistrationPlan,
): readonly AotRuntimeRegistrationKind[] {
  const order: AotRuntimeRegistrationKind[] = [
    'coercion',
    'expression-parser',
    'template-compiler',
    'dirty-checker',
    'node-observer-locator',
  ];
  if (runtimeRegistrationSelectionReferences(plan.resources).length > 0) {
    order.push('default-resources');
  }
  if (plan.eventModifier != null) {
    order.push('event-modifier');
  }
  if (runtimeRegistrationSelectionReferences(plan.renderers).length > 0) {
    order.push('default-renderers');
  }
  return order;
}

/**
 * The browser facade is emitted explicitly because it belongs to the generated module, not to this
 * Node-side package. Keeping its imported names visible here avoids a class-toString contract whose
 * lexical dependencies could drift independently of the generated imports.
 */
function emitAotBrowserFacade(): string[] {
  return [
    'export const AotPlatform = BrowserPlatform.getOrCreate(globalThis);',
    '',
    'function createAotContainer() {',
    '  return DI.createContainer().register(',
    '    Registration.instance(IPlatform, AotPlatform),',
    '    AotConfiguration,',
    '  );',
    '}',
    '',
    'export class AotBrowserAurelia extends RuntimeHtmlAurelia {',
    '  constructor(container = createAotContainer()) {',
    '    super(container);',
    '  }',
    '',
    '  static app(config) {',
    '    return new AotBrowserAurelia().app(config);',
    '  }',
    '',
    '  static enhance(config) {',
    '    return new AotBrowserAurelia().enhance(config);',
    '  }',
    '',
    '  static register(...params) {',
    '    return new AotBrowserAurelia().register(...params);',
    '  }',
    '',
    '  app(config) {',
    '    if (CustomElement.isType(config)) {',
    '      const definition = CustomElement.getDefinition(config);',
    '      let host = document.querySelector(definition.name);',
    '      if (host === null) {',
    '        host = document.body;',
    '      }',
    '      return super.app({ host, component: config });',
    '    }',
    '',
    '    return super.app(config);',
    '  }',
    '}',
  ];
}

function assertDistinctExpressions(expressions: readonly AotRuntimeExpressionEntry[]): void {
  const keys = new Set<string>();
  for (const expression of expressions) {
    const key = `${expression.expressionType}\0${expression.source}`;
    if (keys.has(key)) {
      throw new Error(
        `AOT runtime plan contains duplicate ${expression.expressionType} source ${JSON.stringify(expression.source)}.`,
      );
    }
    keys.add(key);
  }
}
