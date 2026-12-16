import { createHash } from 'node:crypto';

import type {
  TemplateCompilerCompiledHandoffAttribute,
  TemplateCompilerCompiledHandoffBindable,
  TemplateCompilerCompiledHandoffDependencyReference,
  TemplateCompilerCompiledHandoffDefinition,
  TemplateCompilerCompiledHandoffElement,
  TemplateCompilerCompiledHandoffInstructionValue,
  TemplateCompilerCompiledHandoffSpreadCase,
  TemplateCompilerCompiledHandoffSpreadPlan,
  TemplateCompilerCompiledHandoffTree,
  TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import {
  CustomElementTemplateModuleRole,
  ResourceCarrierKind,
  TemplateCompilerFrameworkInstructionType,
  TemplateCompilerRuntimeElementDataKind,
} from '@aurelia-ls/semantic-runtime/browser-template';
import { pascalCase } from '@aurelia/kernel';
import { visitCompiledHandoffInstructions } from './compiled-instructions.js';
import type { TemplateAssetPlan } from './template-assets.js';
import { emitTemplateModule, joinTemplateCode, type AotGeneratedBindingRead, type TemplateCode } from './template-source-map.js';

import {
  AOT_COMPILED_DEFINITION_IDENTITY_PROTOCOL,
  AOT_RUNTIME_SPREAD_CAPTURE_PROTOCOL,
  AOT_RUNTIME_SPREAD_PLAN_PROTOCOL,
  type AotRuntimeSpreadPlanCase,
} from './runtime-spread-plan.js';

const htmlNamespace = 'http://www.w3.org/1999/xhtml';
export type AotArtifactErrorCode =
  | 'AOT_ARTIFACT_INVALID_SOURCE'
  | 'AOT_ARTIFACT_INVALID_HANDOFF'
  | 'AOT_ARTIFACT_UNSUPPORTED_HEADER'
  | 'AOT_ARTIFACT_UNSUPPORTED_VALUE';

export class AotArtifactError extends Error {
  /** Absolute authored source and half-open UTF-16 offsets when the failed operation is known. */
  readonly id?: string;
  readonly start?: number;
  readonly end?: number;
  /** Vite/Rollup uses one-based lines and zero-based columns. */
  readonly loc?: { readonly file: string; readonly line: number; readonly column: number };

  public constructor(
    readonly code: AotArtifactErrorCode,
    message: string,
    readonly sourcePath: string,
    site?: Pick<AotArtifactError, 'id' | 'start' | 'end' | 'loc'>,
  ) {
    super(message);
    this.name = 'AotArtifactError';
    this.id = site?.id;
    this.start = site?.start;
    this.end = site?.end;
    this.loc = site?.loc;
  }
}

export interface AotRawSourceMap {
  readonly version: 3;
  readonly file: string;
  readonly sources: string[];
  readonly sourcesContent: string[];
  readonly names: string[];
  readonly mappings: string;
}

export interface AotTemplateModuleArtifact {
  readonly bindingReads: readonly AotGeneratedBindingRead[];
  readonly sourcePath: string;
  readonly definitionName: string;
  readonly needsCompile: false;
  readonly code: string;
  readonly map: AotRawSourceMap;
  readonly digest: string;
}

export interface AotTemplateModuleEmissionRequest {
  /** Omit private definition identity tags only on a closed whole-app absence proof. */
  readonly spreadLookup?: boolean;
  readonly assets?: TemplateAssetPlan;
  readonly handoff: TemplateCompilerCompiledHandoffValue;
  readonly projectRoot: string;
  readonly sourcePath: string;
  readonly sourceText: string;
}

export interface AotDefinitionDependencyPlan {
  readonly imports: readonly string[];
  readonly byDefinitionId: ReadonlyMap<string, readonly string[]>;
}

/** Shared compiler-final definition serializer used by complete HTML modules and carrier patches. */
export class AotCompiledTemplateEmission {
  public readonly definitions: readonly TemplateCompilerCompiledHandoffDefinition[];
  public readonly root: TemplateCompilerCompiledHandoffDefinition;
  public readonly instructionImports: readonly string[];
  readonly #definitionById: ReadonlyMap<string, TemplateCompilerCompiledHandoffDefinition>;
  readonly #variableByDefinitionId: ReadonlyMap<string, string>;
  readonly #realizedNameByDefinitionId: ReadonlyMap<string, string>;

  public constructor(readonly request: AotTemplateModuleEmissionRequest) {
    const definitions = new Map(request.handoff.definitions.map((definition) => [
      definition.definitionId,
      definition,
    ]));
    if (definitions.size !== request.handoff.definitions.length) {
      throw invalidHandoff(request, 'Compiled handoff contains duplicate definition ids.');
    }
    const root = definitions.get(request.handoff.rootDefinitionId);
    if (root == null || root.owner.ownerKind !== 'root') {
      throw invalidHandoff(request, 'Compiled handoff has no exact root definition.');
    }
    if (root.header.name !== request.handoff.resourceName || root.header.name == null) {
      throw invalidHandoff(request, 'Compiled handoff root name disagrees with its resource name.');
    }
    this.definitions = request.handoff.definitions;
    this.root = root;
    let hasTranslationKey = false;
    visitCompiledHandoffInstructions(request.handoff, instruction => {
      if (instruction.type === TemplateCompilerFrameworkInstructionType.TranslationBinding) hasTranslationKey = true;
    });
    this.instructionImports = [
      ...(request.assets?.imports ?? []),
      ...(hasTranslationKey ? ["import { CustomExpression as $aotTranslationKey } from '@aurelia/expression-parser';"] : []),
    ];
    this.#definitionById = definitions;
    this.#variableByDefinitionId = new Map(request.handoff.definitions.map((definition, index) => [
      definition.definitionId,
      `$definition${index}`,
    ]));
    this.#realizedNameByDefinitionId = new Map(request.handoff.definitions.map((definition, index) => [
      definition.definitionId,
      definition.header.name ?? `${request.handoff.resourceName}-view-${index}`,
    ]));
  }

  public declarationLines(): readonly string[] {
    return this.definitions.map((definition) =>
      `const ${this.variableFor(definition.definitionId)} = {};`
    );
  }

  /** Tag a realized definition (or its compiler patch), never an authored definition name or alias. */
  public definitionIdentityLines(
    value: string,
    definition: TemplateCompilerCompiledHandoffDefinition = this.root,
  ): readonly string[] {
    if (this.request.spreadLookup === false) return [];
    const identity = definition.owner.ownerKind === 'root'
      ? this.request.handoff.address.definitionIdentityHandle
      : definition.owner.ownerKind === 'local-template'
        ? definition.owner.definitionIdentityHandle
        : null;
    const token = definitionIdentityToken(identity);
    return token == null ? [] : [
      `Object.defineProperty(${value}, Symbol.for(${JSON.stringify(AOT_COMPILED_DEFINITION_IDENTITY_PROTOCOL)}), { value: ${JSON.stringify(token)} });`,
    ];
  }

  public dependencyPlanFor(
    definitions: readonly TemplateCompilerCompiledHandoffDefinition[],
  ): AotDefinitionDependencyPlan {
    return planDependencies(this.request, definitions);
  }

  public completeDefinitionValue(
    definition: TemplateCompilerCompiledHandoffDefinition,
    dependencies: AotDefinitionDependencyPlan,
  ): TemplateCode {
    validateHeader(definition, this.request);
    return definitionValue(
      definition,
      this.request,
      this.#variableByDefinitionId,
      this.#realizedNameByDefinitionId,
      dependencies.byDefinitionId,
    );
  }

  public compilerPatchValue(definition: TemplateCompilerCompiledHandoffDefinition = this.root): TemplateCode {
    if (definition.header.needsCompile !== false) {
      throw invalidHandoff(this.request, `Definition '${definition.definitionId}' is not compiler-final.`);
    }
    return [
      '{ "template": ', emitTemplateNodeValue(definition.tree, this.request),
      ', "instructions": ', instructionRows(definition.rows, this.request, this.#variableByDefinitionId),
      ', "surrogates": ', instructionOperations(definition.surrogates, this.request, this.#variableByDefinitionId),
      ', "hasSlots": ', emitJavaScriptValue(definition.header.hasSlots, this.request),
      ', "needsCompile": false, "compilerAddedDependencies": [] }',
    ];
  }

  public variableFor(definitionId: string): string {
    if (!this.#definitionById.has(definitionId)) {
      throw invalidHandoff(this.request, `Compiled handoff cannot resolve '${definitionId}'.`);
    }
    return requireMap(this.#variableByDefinitionId, definitionId, this.request);
  }
}

/** Shared two-pass generated-Type plan for one source-owned scoped local-definition forest. */
export class AotLocalDefinitionEmission {
  readonly definitions: readonly TemplateCompilerCompiledHandoffDefinition[];
  readonly #localTypeByDefinitionId: ReadonlyMap<string, string>;
  readonly #initialByDefinitionId: ReadonlyMap<string, string>;
  readonly #localsByParent: ReadonlyMap<string, readonly TemplateCompilerCompiledHandoffDefinition[]>;

  public constructor(readonly emission: AotCompiledTemplateEmission) {
    this.definitions = emission.definitions.filter((definition) => definition.owner.ownerKind === 'local-template');
    this.#localTypeByDefinitionId = new Map(this.definitions.map((definition, index) => [
      definition.definitionId,
      `$localType${index}`,
    ]));
    this.#initialByDefinitionId = new Map(this.definitions.map((definition, index) => [
      definition.definitionId,
      `$localInitialDependencies${index}`,
    ]));
    const mutableByParent = new Map<string, TemplateCompilerCompiledHandoffDefinition[]>();
    for (const definition of this.definitions) {
      if (definition.owner.ownerKind !== 'local-template') continue;
      const siblings = mutableByParent.get(definition.owner.parentDefinitionId);
      if (siblings == null) mutableByParent.set(definition.owner.parentDefinitionId, [definition]);
      else siblings.push(definition);
    }
    for (const siblings of mutableByParent.values()) {
      siblings.sort((left, right) => {
        if (left.owner.ownerKind !== 'local-template' || right.owner.ownerKind !== 'local-template') return 0;
        return left.owner.compilerAddedDependencyOrdinal - right.owner.compilerAddedDependencyOrdinal;
      });
      if (siblings.some((sibling, ordinal) =>
        sibling.owner.ownerKind !== 'local-template'
        || sibling.owner.compilerAddedDependencyOrdinal !== ordinal
      )) {
        throw new Error('AOT local sibling cohort has a sparse or duplicate compiler-added dependency order.');
      }
    }
    this.#localsByParent = mutableByParent;
  }

  public get hasLocals(): boolean {
    return this.definitions.length > 0;
  }

  public typeDeclarationLines(): readonly string[] {
    return this.definitions.map((definition, index) =>
      `const ${this.typeVariable(definition.definitionId)} = CustomElement.generateType(${JSON.stringify(
        pascalCase(definition.header.name ?? `local-${index}`),
      )});`
    );
  }

  public rootTypeDeclarationLine(variable: string): string {
    return `const ${variable} = CustomElement.generateType(${JSON.stringify(pascalCase(this.emission.root.header.name!))});`;
  }

  public materializationLines(
    ownerType: string,
    ownerDefinition: string,
    indent = '',
  ): readonly string[] {
    const lines: string[] = [];
    for (const definition of this.definitions) {
      if (definition.owner.ownerKind !== 'local-template') continue;
      const parentId = definition.owner.parentDefinitionId;
      const siblings = this.#localsByParent.get(parentId) ?? [];
      const siblingTypes = siblings
        .filter((sibling) => sibling !== definition)
        .map((sibling) => this.typeVariable(sibling.definitionId));
      const parentIsRoot = parentId === this.emission.root.definitionId;
      const parentInitial = parentIsRoot ? `${ownerDefinition}.dependencies` : this.initialVariable(parentId);
      const parentType = parentIsRoot ? ownerType : this.typeVariable(parentId);
      lines.push(
        `${indent}const ${this.initialVariable(definition.definitionId)} = [`
        + `...${parentInitial}, ${parentType}${siblingTypes.length === 0 ? '' : `, ${siblingTypes.join(', ')}`}];`,
      );
    }
    for (const definition of this.definitions) {
      const directChildren = this.#localsByParent.get(definition.definitionId) ?? [];
      const finalDependencies = [
        `...${this.initialVariable(definition.definitionId)}`,
        ...directChildren.map((child) => this.typeVariable(child.definitionId)),
      ];
      const definitionVariable = this.emission.variableFor(definition.definitionId);
      lines.push(
        `${indent}${definitionVariable}.dependencies = [${finalDependencies.join(', ')}];`,
        `${indent}CustomElement.define(${definitionVariable}, ${this.typeVariable(definition.definitionId)});`,
        ...this.emission.definitionIdentityLines(
          `CustomElement.getDefinition(${this.typeVariable(definition.definitionId)})`,
          definition,
        ).map((line) => `${indent}${line}`),
      );
    }
    return lines;
  }

  public directRootTypeVariables(): readonly string[] {
    return (this.#localsByParent.get(this.emission.root.definitionId) ?? [])
      .map((definition) => this.typeVariable(definition.definitionId));
  }

  private typeVariable(definitionId: string): string {
    return requireLocalValue(this.#localTypeByDefinitionId, definitionId, 'Type shell');
  }

  private initialVariable(definitionId: string): string {
    return requireLocalValue(this.#initialByDefinitionId, definitionId, 'initial dependency plan');
  }
}

/** Realize one detached semantic-runtime handoff as the module namespace consumed by Aurelia conventions. */
export class AotTemplateModuleEmitter {
  public emit(request: AotTemplateModuleEmissionRequest): AotTemplateModuleArtifact {
    const emission = new AotCompiledTemplateEmission(request);
    const locals = new AotLocalDefinitionEmission(emission);
    const dependencies = emission.dependencyPlanFor(emission.definitions);
    const rootVariable = emission.variableFor(emission.root.definitionId);
    const rootTypeVariable = '$rootType';
    const lines: TemplateCode[] = [
      "import { CustomElement } from '@aurelia/runtime-html';",
      ...emission.instructionImports,
      ...dependencies.imports,
      '',
      ...emission.declarationLines(),
      '',
      ...(locals.hasLocals ? [locals.rootTypeDeclarationLine(rootTypeVariable), ...locals.typeDeclarationLines(), ''] : []),
    ];

    for (const definition of [...emission.definitions].reverse()) {
      const variable = emission.variableFor(definition.definitionId);
      const value = emission.completeDefinitionValue(definition, dependencies);
      lines.push([`Object.assign(${variable}, `, value, ');']);
    }

    if (locals.hasLocals) {
      lines.push(
        ...locals.materializationLines(rootTypeVariable, rootVariable),
        `${rootVariable}.dependencies.push(${locals.directRootTypeVariables().join(', ')});`,
        `const $rootResourceType = CustomElement.define(${rootVariable}, ${rootTypeVariable});`,
        ...emission.definitionIdentityLines('CustomElement.getDefinition($rootResourceType)'),
      );
    }
    const registrationLines = locals.hasLocals
      ? [
          'export function register(container) {',
          '  container.register($rootResourceType);',
          '}',
        ]
      : [
          'let $registeredDefinition;',
          'export function register(container) {',
          '  if ($registeredDefinition == null) {',
          `    $registeredDefinition = CustomElement.define(${rootVariable});`,
          ...emission.definitionIdentityLines('CustomElement.getDefinition($registeredDefinition)').map((line) => `    ${line}`),
          '  }',
          '  container.register($registeredDefinition);',
          '}',
        ];
    lines.push(
      '',
      `export const name = ${rootVariable}.name;`,
      `export const template = ${rootVariable}.template;`,
      'export default template;',
      `export const dependencies = ${rootVariable}.dependencies;`,
      `export const bindables = ${rootVariable}.bindables;`,
      `export const aliases = ${rootVariable}.aliases;`,
      `export const capture = ${rootVariable}.capture;`,
      `export const containerless = ${rootVariable}.containerless;`,
      `export const shadowOptions = ${rootVariable}.shadowOptions;`,
      `export const hasSlots = ${rootVariable}.hasSlots;`,
      `export const enhance = ${rootVariable}.enhance;`,
      `export const strict = ${rootVariable}.strict;`,
      `export const needsCompile = ${rootVariable}.needsCompile;`,
      `export const instructions = ${rootVariable}.instructions;`,
      `export const surrogates = ${rootVariable}.surrogates;`,
      '',
      ...registrationLines,
      '',
    );

    const { code, map, bindingReads } = emitTemplateModule(lines, request, '?aurelia-aot');
    return {
      sourcePath: request.sourcePath,
      definitionName: request.handoff.resourceName,
      needsCompile: false,
      code,
      map,
      bindingReads,
      digest: digestAotArtifact(code, map),
    };
  }
}

export { createAotRawSourceMap } from './template-source-map.js';

export function digestAotArtifact(code: string, map: AotRawSourceMap): string {
  return `sha256:${createHash('sha256').update(code).update('\0').update(JSON.stringify(map)).digest('hex')}`;
}

function definitionValue(
  definition: TemplateCompilerCompiledHandoffDefinition,
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
  realizedNameByDefinitionId: ReadonlyMap<string, string>,
  dependenciesByDefinitionId: ReadonlyMap<string, readonly string[]>,
): TemplateCode {
  const header = definition.header;
  const fields = [
    ['type', emitJavaScriptValue(header.type, request)],
    ['name', emitJavaScriptValue(requireMap(realizedNameByDefinitionId, definition.definitionId, request), request)],
    ['template', emitTemplateNodeValue(definition.tree, request)],
    ['dependencies', `[${(dependenciesByDefinitionId.get(definition.definitionId) ?? []).join(', ')}]`],
    ['bindables', bindableRecord(header.bindables, request)],
    ['aliases', emitJavaScriptValue(header.aliases, request)],
    ['capture', captureValue(header.capture.kind, request)],
    ['containerless', emitJavaScriptValue(header.containerless, request)],
    ['shadowOptions', emitJavaScriptValue(header.shadowOptions, request)],
    ['hasSlots', emitJavaScriptValue(header.hasSlots, request)],
    ['enhance', emitJavaScriptValue(header.enhance, request)],
    ['strict', emitJavaScriptValue(header.strict ?? false, request)],
    ['needsCompile', 'false'],
    ['instructions', instructionRows(definition.rows, request, variableByDefinitionId)],
    ['surrogates', instructionOperations(definition.surrogates, request, variableByDefinitionId)],
  ] as const;
  return ['{ ', joinTemplateCode(fields.map(([name, value]) => [`${name}: `, value]), ', '), ' }'];
}

function validateHeader(
  definition: TemplateCompilerCompiledHandoffDefinition,
  request: AotTemplateModuleEmissionRequest,
): void {
  const header = definition.header;
  if (header.needsCompile !== false) {
    throw invalidHandoff(request, `Definition '${definition.definitionId}' is not compiler-final.`);
  }
  if (String(header.capture.kind) !== 'none' && String(header.capture.kind) !== 'all') {
    throw unsupportedHeader(request, `Definition '${definition.definitionId}' has a capture predicate.`);
  }
  // A paired HTML namespace supplies the template, not the class. The
  // framework merges Watch metadata from that class exactly once; copying
  // callbacks into the namespace would duplicate them or lose their receiver.
  const classOwned = definition.definitionId === request.handoff.rootDefinitionId
    && header.headerKind === 'root-resource-overlay'
    && request.handoff.address.sourceAttachment?.templateModuleRole === CustomElementTemplateModuleRole.DefinitionModule;
  if (header.watches.length > 0 && !classOwned) {
    throw unsupportedHeader(request, `Definition '${definition.definitionId}' has executable watches.`);
  }
  for (const bindable of header.bindables) {
    if (String(bindable.setter.kind) !== 'default') {
      throw unsupportedHeader(
        request,
        `Bindable '${bindable.name}' on '${definition.definitionId}' has executable setter '${bindable.setter.kind}'.`,
      );
    }
  }
}

function planDependencies(
  request: AotTemplateModuleEmissionRequest,
  definitions: readonly TemplateCompilerCompiledHandoffDefinition[],
): AotDefinitionDependencyPlan {
  const variableBySpecifier = new Map<string, string>();
  const byDefinitionId = new Map<string, readonly string[]>();
  const attachment = request.handoff.address.sourceAttachment;
  let needsAliasRegistry = false;
  for (const definition of definitions) {
    const variables = definition.header.dependencies.flatMap((dependency) => {
      // The official conventions transform appends these class references to the imported
      // HTML namespace at the owning class. Importing the carrier here would create a cycle.
      if (definition.definitionId === request.handoff.rootDefinitionId
        && attachment?.templateModuleRole === CustomElementTemplateModuleRole.DefinitionModule
        && (attachment.carrierKind === ResourceCarrierKind.Convention || attachment.carrierKind === ResourceCarrierKind.Decorator)
        && dependency.moduleKey === attachment.owningModuleKey && dependency.localName != null
        && dependency.identityHandle != null && String(dependency.dependencyKind) === 'resource') return [];
      const specifier = dependencySpecifier(dependency, definition.definitionId, request);
      let variable = variableBySpecifier.get(specifier);
      if (variable == null) {
        variable = `$dependency${variableBySpecifier.size}`;
        variableBySpecifier.set(specifier, variable);
      }
      if (dependency.importAliases == null) return variable;
      needsAliasRegistry = true;
      const { __MAIN__: main, ...named } = dependency.importAliases;
      return `$aliasedResourcesRegistry(${variable}, ${JSON.stringify(main ?? null)}, ${JSON.stringify(named)})`;
    });
    byDefinitionId.set(definition.definitionId, variables);
  }
  const imports = [...variableBySpecifier].map(([specifier, variable]) =>
    `import * as ${variable} from ${JSON.stringify(specifier)};`);
  if (needsAliasRegistry) imports.unshift("import { aliasedResourcesRegistry as $aliasedResourcesRegistry } from '@aurelia/kernel';");
  return { imports, byDefinitionId };
}

function dependencySpecifier(
  dependency: TemplateCompilerCompiledHandoffDependencyReference,
  definitionId: string,
  request: AotTemplateModuleEmissionRequest,
): string {
  const { moduleKey, htmlImport } = dependency;
  if (dependency.localName == null && dependency.registryKind == null && dependency.cssModulesInput == null
    && String(dependency.dependencyKind) === 'resource') {
    if (moduleKey != null && htmlImport == null) {
      return relativeModuleSpecifier(request.sourcePath, pathForModuleKey(moduleKey, request));
    }
    // Keep the convention preprocessor's namespace import. The captured
    // target proves identity; importing its private path bypasses exports.
    if (moduleKey == null && htmlImport?.closedSourcePath && dependency.importAliases == null
      && request.handoff.address.sourceAttachment?.templateModuleRole === CustomElementTemplateModuleRole.DefinitionModule) {
      return htmlImport.specifier;
    }
  }
  throw unsupportedHeader(
    request,
    `Definition '${definitionId}' has dependency '${htmlImport?.specifier ?? dependency.keyName ?? '(unnamed)'}' without one whole resource module.`,
  );
}

function pathForModuleKey(moduleKey: string, request: AotTemplateModuleEmissionRequest): string {
  if (/^(?:[A-Za-z]:[\\/]|\/)/u.test(moduleKey)) return moduleKey;
  return `${request.projectRoot.replace(/[\\/]$/u, '')}/${moduleKey}`;
}

function relativeModuleSpecifier(sourcePath: string, targetPath: string): string {
  const sourceSegments = sourcePath.replaceAll('\\', '/').split('/');
  sourceSegments.pop();
  const targetSegments = targetPath.replaceAll('\\', '/').split('/');
  while (
    sourceSegments.length > 0
    && targetSegments.length > 0
    && sourceSegments[0]?.toLowerCase() === targetSegments[0]?.toLowerCase()
  ) {
    sourceSegments.shift();
    targetSegments.shift();
  }
  const relative = `${'../'.repeat(sourceSegments.length)}${targetSegments.join('/')}`;
  return relative.startsWith('.') ? relative : `./${relative}`;
}

function captureValue(kind: string, request: AotTemplateModuleEmissionRequest): string {
  if (kind === 'none') return 'false';
  if (kind === 'all') return 'true';
  throw unsupportedHeader(request, `Capture kind '${kind}' cannot be emitted.`);
}

function bindableRecord(
  bindables: readonly TemplateCompilerCompiledHandoffBindable[],
  request: AotTemplateModuleEmissionRequest,
): string {
  const values = bindables.map((bindable) => {
    const value = {
      name: bindable.name,
      attribute: bindable.attribute,
      callback: bindable.callback,
      mode: bindable.mode,
    };
    return `${emitJavaScriptValue(bindable.name, request)}: ${emitJavaScriptValue(value, request)}`;
  });
  return `{ ${values.join(', ')} }`;
}

function instructionRows(
  rows: TemplateCompilerCompiledHandoffDefinition['rows'],
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): TemplateCode {
  const operations = rows.map((row) => instructionOperations(row, request, variableByDefinitionId));
  return ['[', joinTemplateCode(operations, ', '), ']'];
}

function instructionOperations(
  entries: TemplateCompilerCompiledHandoffDefinition['surrogates'],
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): TemplateCode {
  const operations = entries.map(({ value, source, scopeReads }): TemplateCode => {
    if (scopeReads?.length && value.type === TemplateCompilerFrameworkInstructionType.HydrateElement) {
      // The parent operation maps to the element. A nested bindable transfer has a
      // different authored expression, even when multiple transfers read the same name.
      const byIndex = new Map(scopeReads.map(read => [read.propIndex, read]));
      const { before, after } = elementInstruction(value, request, variableByDefinitionId);
      const props = value.props.map((prop, index) => {
        const code = instructionValue(prop, request, variableByDefinitionId);
        const read = byIndex.get(index);
        if (read == null || prop.type !== TemplateCompilerFrameworkInstructionType.PropertyBinding) return { code, source };
        return { code, source: read.source, binding: { read, targetProperty: prop.to } };
      });
      return [{ code: before, source }, '[', joinTemplateCode(props, ', '), ']', { code: after, source }];
    }
    const code = instructionValue(value, request, variableByDefinitionId);
    const read = scopeReads?.[0];
    return read?.target === 'text' && value.type === TemplateCompilerFrameworkInstructionType.TextBinding
      ? { code, source: read.source, binding: { read, targetProperty: null } }
      : { code, source };
  });
  return ['[', joinTemplateCode(operations, ', '), ']'];
}

function elementInstruction(
  value: Extract<TemplateCompilerCompiledHandoffInstructionValue, { type: TemplateCompilerFrameworkInstructionType.HydrateElement }>,
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
) {
  const projections = value.projections == null
    ? 'null'
    : objectLiteral(Object.fromEntries(value.projections.map((projection) => [
        projection.slotName,
        requireMap(variableByDefinitionId, projection.definition.definitionId, request),
      ])));
  const captures = spreadCapturesValue(value.captures, value.spreadPlan, request, variableByDefinitionId);
  const data = value.data.dataKind === TemplateCompilerRuntimeElementDataKind.None
    ? '{}'
    : objectLiteral({ name: emitJavaScriptValue(value.data.name, request) });
  return {
    before: `{ "type": ${value.type}, "res": ${emitJavaScriptValue(value.res, request)}, "props": `,
    after: `, "projections": ${projections}, "containerless": ${value.containerless}, "captures": ${captures}, "data": ${data} }`,
  };
}

function instructionList(
  values: readonly TemplateCompilerCompiledHandoffInstructionValue[],
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): string {
  return `[${values.map((value) => instructionValue(value, request, variableByDefinitionId)).join(', ')}]`;
}

function instructionValue(
  value: TemplateCompilerCompiledHandoffInstructionValue,
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): string {
  if (value.type === TemplateCompilerFrameworkInstructionType.TranslationBinding) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      from: `new $aotTranslationKey(${emitJavaScriptValue(value.from.value, request)})`,
      to: emitJavaScriptValue(value.to, request),
      mode: emitJavaScriptValue(value.mode, request),
    });
  }
  if (value.type === TemplateCompilerFrameworkInstructionType.HydrateTemplateController) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      def: requireMap(variableByDefinitionId, value.def.definitionId, request),
      ...(value.linked ? { linked: 'true' } : {}),
      res: emitJavaScriptValue(value.res, request),
      alias: 'void 0',
      props: instructionList(value.props, request, variableByDefinitionId),
    });
  }
  if (value.type === TemplateCompilerFrameworkInstructionType.HydrateAttribute) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      res: emitJavaScriptValue(value.res, request),
      alias: emitJavaScriptValue(value.alias, request),
      props: instructionList(value.props, request, variableByDefinitionId),
    });
  }
  if (value.type === TemplateCompilerFrameworkInstructionType.HydrateElement) {
    const { before, after } = elementInstruction(value, request, variableByDefinitionId);
    return before + instructionList(value.props, request, variableByDefinitionId) + after;
  }
  if (value.type === TemplateCompilerFrameworkInstructionType.HydrateLetElement) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      instructions: instructionList(value.instructions, request, variableByDefinitionId),
      toBindingContext: emitJavaScriptValue(value.toBindingContext, request),
    });
  }
  if (
    value.type === TemplateCompilerFrameworkInstructionType.IteratorBinding
    || value.type === TemplateCompilerFrameworkInstructionType.VirtualizationIterateBinding
  ) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      forOf: emitJavaScriptValue(value.forOf, request),
      to: emitJavaScriptValue(value.to, request),
      props: instructionList(value.props, request, variableByDefinitionId),
    });
  }
  if (value.type === TemplateCompilerFrameworkInstructionType.SpreadElementProp) {
    return objectLiteral({
      type: emitJavaScriptValue(value.type, request),
      instruction: instructionValue(value.instruction, request, variableByDefinitionId),
    });
  }
  return emitJavaScriptValue(value, request);
}

function spreadCapturesValue(
  captures: readonly unknown[],
  plan: TemplateCompilerCompiledHandoffSpreadPlan | null,
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): string {
  const value = emitJavaScriptValue(captures, request);
  if (plan == null) return value;
  const cases = plan.cases.map((entry) => spreadCaseValue(entry, request, variableByDefinitionId));
  return [
    '(() => {',
    `  const $captures = ${value};`,
    `  const $plan = [${cases.join(', ')}];`,
    `  Object.defineProperty($captures, Symbol.for(${JSON.stringify(AOT_RUNTIME_SPREAD_PLAN_PROTOCOL)}), { value: $plan });`,
    '  for (let $ordinal = 0; $ordinal < $captures.length; $ordinal++) {',
    `    Object.defineProperty($captures[$ordinal], Symbol.for(${JSON.stringify(AOT_RUNTIME_SPREAD_CAPTURE_PROTOCOL)}), { value: { plan: $plan, ordinal: $ordinal } });`,
    '  }',
    '  return $captures;',
    '})()',
  ].join('\n');
}

function spreadCaseValue(
  value: TemplateCompilerCompiledHandoffSpreadCase,
  request: AotTemplateModuleEmissionRequest,
  variableByDefinitionId: ReadonlyMap<string, string>,
): string {
  const runtimeCase = {
    captureOrdinals: value.captureOrdinals,
    requestorName: value.requestorName,
    requestorKey: value.requestorKey,
    requestorDefinitionIdentity: definitionIdentityToken(value.requestorDefinitionIdentity),
    targetNamespaceUri: value.target.namespaceUri,
    targetLocalName: value.target.localName,
    targetDefinitionMatch: value.target.targetDefinitionMatch,
    targetDefinitionName: value.target.targetDefinitionMatch === 'explicit-definition'
      ? value.target.definitionName
      : null,
    targetDefinitionKey: value.target.targetDefinitionMatch === 'explicit-definition'
      ? value.target.definitionKey
      : null,
    targetDefinitionIdentity: value.target.targetDefinitionMatch === 'explicit-definition'
      ? definitionIdentityToken(value.target.definitionIdentity)
      : null,
  } satisfies Omit<AotRuntimeSpreadPlanCase, 'instructions'>;
  return objectLiteral({
    captureOrdinals: emitJavaScriptValue(runtimeCase.captureOrdinals, request),
    requestorName: emitJavaScriptValue(runtimeCase.requestorName, request),
    requestorKey: emitJavaScriptValue(runtimeCase.requestorKey, request),
    requestorDefinitionIdentity: emitJavaScriptValue(runtimeCase.requestorDefinitionIdentity, request),
    targetNamespaceUri: emitJavaScriptValue(runtimeCase.targetNamespaceUri, request),
    targetLocalName: emitJavaScriptValue(runtimeCase.targetLocalName, request),
    targetDefinitionMatch: emitJavaScriptValue(runtimeCase.targetDefinitionMatch, request),
    targetDefinitionName: emitJavaScriptValue(runtimeCase.targetDefinitionName, request),
    targetDefinitionKey: emitJavaScriptValue(runtimeCase.targetDefinitionKey, request),
    targetDefinitionIdentity: emitJavaScriptValue(runtimeCase.targetDefinitionIdentity, request),
    instructions: instructionList(value.instructions, request, variableByDefinitionId),
  });
}

function definitionIdentityToken(identity: string | null): string | null {
  return identity == null ? null : createHash('sha256').update(identity).digest('hex');
}

function emitTemplateNodeValue(
  tree: TemplateCompilerCompiledHandoffTree,
  request: AotTemplateModuleEmissionRequest,
): TemplateCode {
  const nodes = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const attributes = new Map(tree.attributes.map((attribute) => [attribute.attributeId, attribute]));
  if (nodes.size !== tree.nodes.length || attributes.size !== tree.attributes.length) {
    throw invalidHandoff(request, 'Compiled tree contains duplicate node or attribute ids.');
  }
  const carrier = nodes.get(tree.compilerCarrierNodeId);
  const content = nodes.get(tree.compilerContentNodeId);
  if (carrier?.nodeKind !== 'element' || carrier.tagName !== 'template' || content?.nodeKind !== 'fragment') {
    throw invalidHandoff(request, 'Compiled tree carrier/content is not one template and fragment pair.');
  }
  if (tree.carrierOwnerDocument !== 'platform' && tree.carrierOwnerDocument !== 'template-contents') {
    throw invalidHandoff(request, 'Compiled tree is missing its carrier document affiliation.');
  }
  if (tree.contentOwnerDocument !== 'platform' && tree.contentOwnerDocument !== 'template-contents') {
    throw invalidHandoff(request, 'Compiled tree is missing its content document affiliation.');
  }
  const variableByNodeId = new Map(tree.nodes.map((node, index) => [node.nodeId, `$node${index}`]));
  const emitted = new Set<string>();
  const carrierVariable = requireMap(variableByNodeId, tree.compilerCarrierNodeId, request);
  const lines: TemplateCode[] = [
    '(() => {',
    '  const $platformDocument = globalThis.document;',
    "  if ($platformDocument == null) throw new Error('AOT browser template requires globalThis.document.');",
    // Build before adoption so native custom elements upgrade when the runtime instantiates the view, not at import.
    "  const $document = $platformDocument.createElement('template').content.ownerDocument;",
  ];

  const emitNode = (nodeId: string, appendToParent: string | null): void => {
    if (emitted.has(nodeId)) {
      throw invalidHandoff(request, `Compiled tree node '${nodeId}' has more than one structural owner.`);
    }
    const node = nodes.get(nodeId);
    if (node == null) throw invalidHandoff(request, `Compiled tree references missing node '${nodeId}'.`);
    emitted.add(nodeId);
    const variable = requireMap(variableByNodeId, nodeId, request);
    switch (node.nodeKind) {
      case 'fragment':
        lines.push(`  const ${variable} = $document.createDocumentFragment();`);
        for (const childId of node.children) emitNode(childId, `${variable}.append`);
        break;
      case 'element': {
        if (node.customElementIs !== null && typeof node.customElementIs !== 'string') {
          throw invalidHandoff(request, 'Compiled element is missing its native custom-element creation input.');
        }
        if (typeof node.parserInertScript !== 'boolean'
          || (node.parserInertScript && (node.namespaceUri !== htmlNamespace || node.tagName !== 'script'))) {
          throw invalidHandoff(request, 'Compiled element has missing or incompatible parser-inert script state.');
        }
        const options = node.customElementIs === null
          ? ''
          : `, { is: ${emitJavaScriptValue(node.customElementIs, request)} }`;
        const create = node.namespaceUri === htmlNamespace
          ? `$document.createElement(${emitJavaScriptValue(node.tagName, request)}${options})`
          : `$document.createElementNS(${emitJavaScriptValue(node.namespaceUri, request)}, ${emitJavaScriptValue(node.tagName, request)})`;
        if (node.parserInertScript) {
          // HTML fragment parsing, unlike createElement in an inert document, marks scripts already started.
          // Parse only the empty element and its original creation-time is value; author code/text stays DOM-built.
          const parser = `${variable}Parser`;
          const is = node.customElementIs === null ? '' : ` is="${escapeHtmlAttribute(node.customElementIs)}"`;
          lines.push(`  const ${parser} = $document.createElement('template');`);
          lines.push({
            code: `  ${parser}.innerHTML = ${emitJavaScriptValue(`<script${is}></script>`, request)};`,
            source: node.source,
          });
          lines.push(`  const ${variable} = ${parser}.content.firstChild;`);
          if (node.customElementIs !== null) lines.push(`  ${variable}.removeAttribute('is');`);
        } else {
          lines.push({ code: `  const ${variable} = ${create};`, source: node.source });
        }
        emitAttributes(node, variable, attributes, request, lines);
        emitNativeRangeInitialization(node, variable, request, lines);
        if (node.templateContentNodeId != null) {
          emitNode(node.templateContentNodeId, `${variable}.content.append`);
        } else {
          let append = `${variable}.append`;
          if (node.namespaceUri === htmlNamespace && node.tagName === 'form' && node.children.length > 1) {
            // A descendant control named "append" can hide the method as soon as its subtree is inserted.
            append = `${variable}Append`;
            lines.push(`  const ${append} = ${variable}.append.bind(${variable});`);
          }
          for (const childId of node.children) emitNode(childId, append);
        }
        break;
      }
      case 'text':
      case 'comment': {
        if (appendToParent == null || typeof node.text !== 'string') {
          throw invalidHandoff(request, 'Compiled text or comment requires a parent and literal data.');
        }
        // append(string) creates one Text in the parent's document, even for an empty
        // string. Keep one write per leaf: adjacent nodes and markers address distinct targets.
        const data = emitJavaScriptValue(node.text, request);
        const leaf = node.nodeKind === 'text' ? data : `$document.createComment(${data})`;
        lines.push({ code: `  ${appendToParent}(${leaf});`, source: node.source });
        return;
      }
    }
    if (appendToParent != null) lines.push(`  ${appendToParent}(${variable});`);
  };

  emitNode(tree.compilerCarrierNodeId, null);
  if (!emitted.has(tree.compilerContentNodeId)) {
    throw invalidHandoff(request, 'Compiler carrier did not structurally own its compiler content fragment.');
  }
  if (tree.carrierOwnerDocument === 'platform') {
    lines.push(`  $platformDocument.adoptNode(${carrierVariable});`);
  }
  if (tree.contentOwnerDocument === 'platform') {
    lines.push(`  $platformDocument.adoptNode(${carrierVariable}.content);`);
  }
  lines.push(`  return ${carrierVariable};`, '})()');
  return joinTemplateCode(lines, '\n');
}

function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;');
}

function emitAttributes(
  node: TemplateCompilerCompiledHandoffElement,
  variable: string,
  attributes: ReadonlyMap<string, TemplateCompilerCompiledHandoffAttribute>,
  request: AotTemplateModuleEmissionRequest,
  lines: TemplateCode[],
): void {
  for (const attributeId of node.attributeIds) {
    const attribute = attributes.get(attributeId);
    if (attribute == null) {
      throw invalidHandoff(request, `Compiled tree references missing attribute '${attributeId}'.`);
    }
    const name = attribute.prefix == null || attribute.name.startsWith(`${attribute.prefix}:`)
      ? attribute.name
      : `${attribute.prefix}:${attribute.name}`;
    // setAttribute lowercases HTML names; a hook's setAttributeNS(null, ...) can intentionally preserve uppercase.
    const requiresExactNullNamespaceName = node.namespaceUri === htmlNamespace
      && attribute.prefix == null && !name.includes(':') && /[A-Z]/u.test(name);
    const asset = request.assets?.values.get(attribute);
    if (asset === null) continue;
    const attributeValue = asset ?? emitJavaScriptValue(attribute.value, request);
    const code = attribute.namespaceUri == null && !requiresExactNullNamespaceName
      ? `  ${variable}.setAttribute(${emitJavaScriptValue(name, request)}, ${attributeValue});`
      : `  ${variable}.setAttributeNS(${emitJavaScriptValue(attribute.namespaceUri, request)}, ${emitJavaScriptValue(name, request)}, ${attributeValue});`;
    lines.push({ code, source: attribute.source });
  }
}

function emitNativeRangeInitialization(
  node: TemplateCompilerCompiledHandoffElement,
  variable: string,
  request: AotTemplateModuleEmissionRequest,
  lines: TemplateCode[],
): void {
  const initialization = node.nativeRangeInitialization;
  if (initialization === null) return;
  if (initialization === undefined || node.namespaceUri !== htmlNamespace || node.tagName !== 'input') {
    throw invalidHandoff(request, 'Compiled element has missing or incompatible native range initialization.');
  }
  // Final attributes alone cannot recover the control value after the compiler consumes native min/type/etc.
  // Restore just those temporary inputs, leaving every retained attribute in its final observable position.
  for (const attribute of initialization.attributes) {
    if (initialization.removals.includes(attribute.name)) {
      lines.push(`  ${variable}.setAttribute(${emitJavaScriptValue(attribute.name, request)}, ${emitJavaScriptValue(attribute.value, request)});`);
    }
  }
  // A content-attribute write recomputes the parsed default through the browser's own sanitization rules without
  // setting the dirty-value flag. Setting .value would change later attribute updates and form.reset behavior.
  const value = initialization.attributes.find(attribute => attribute.name === 'value');
  lines.push(`  ${variable}.setAttribute('value', ${emitJavaScriptValue(value?.value ?? '', request)});`);
  if (value == null) lines.push(`  ${variable}.removeAttribute('value');`);
  for (const name of initialization.removals) {
    lines.push(`  ${variable}.removeAttribute(${emitJavaScriptValue(name, request)});`);
  }
}

type AotArtifactSourceContext = Pick<AotTemplateModuleEmissionRequest, 'sourcePath'>;

function emitJavaScriptValue(value: unknown, request: AotArtifactSourceContext): string {
  if (value === undefined) return 'void 0';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw unsupportedValue(request, `Cannot emit non-finite number '${value}'.`);
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value === 'bigint') return `${value}n`;
  if (Array.isArray(value)) {
    const body = `[${value.map((entry) => emitJavaScriptValue(entry, request)).join(', ')}]`;
    const raw = Object.getOwnPropertyDescriptor(value, 'raw');
    return raw != null && 'value' in raw
      ? `Object.assign(${body}, { raw: ${emitJavaScriptValue(raw.value, request)} })`
      : body;
  }
  if (typeof value !== 'object') {
    throw unsupportedValue(request, `Cannot emit '${typeof value}' runtime value.`);
  }
  const fields: Record<string, string> = {};
  for (const key of Object.keys(value).sort((left, right) => left.localeCompare(right))) {
    fields[key] = emitJavaScriptValue((value as Record<string, unknown>)[key], request);
  }
  return objectLiteral(fields);
}

/** Serialize one semantic-runtime value with the same wire rules used by compiled template payloads. */
export function emitAotJavaScriptValue(value: unknown, sourcePath: string): string {
  return emitJavaScriptValue(value, { sourcePath });
}

function objectLiteral(fields: Readonly<Record<string, string>>): string {
  return `{ ${Object.entries(fields).map(([name, value]) => `${JSON.stringify(name)}: ${value}`).join(', ')} }`;
}

function requireMap<T>(
  values: ReadonlyMap<string, T>,
  key: string,
  request: AotTemplateModuleEmissionRequest,
): T {
  const value = values.get(key);
  if (value == null) throw invalidHandoff(request, `Compiled handoff cannot resolve '${key}'.`);
  return value;
}

function requireLocalValue(values: ReadonlyMap<string, string>, definitionId: string, label: string): string {
  const value = values.get(definitionId);
  if (value == null) throw new Error(`AOT local definition '${definitionId}' has no ${label}.`);
  return value;
}

function invalidHandoff(request: AotTemplateModuleEmissionRequest, message: string): AotArtifactError {
  return new AotArtifactError('AOT_ARTIFACT_INVALID_HANDOFF', message, request.sourcePath);
}

function unsupportedHeader(request: AotTemplateModuleEmissionRequest, message: string): AotArtifactError {
  return new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_HEADER', message, request.sourcePath);
}

function unsupportedValue(request: AotArtifactSourceContext, message: string): AotArtifactError {
  return new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE', message, request.sourcePath);
}
