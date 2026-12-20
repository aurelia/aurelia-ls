import { createHash } from 'node:crypto';
import path from 'node:path';

import type { SemanticApp } from '@aurelia-ls/semantic-runtime';
import {
  CustomElementTemplateModuleRole,
  ResourceCarrierKind,
  type TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import MagicString from 'magic-string';
import ts from 'typescript';

import { AOT_COMPILER_PATCH_RUNTIME_MODULE_ID } from './compiler-patch-runtime-module.js';
import { diagnosticSiteForText } from './compilation-diagnostics.js';
import { AotArtifactError, type AotRawSourceMap } from './template-module-emitter.js';

export const AOT_RUNTIME_MODULE_SPECIFIER = AOT_COMPILER_PATCH_RUNTIME_MODULE_ID;

/**
 * An imported module id alone cannot bind a resource: another plugin can
 * redirect the value import and leave a side-effect import of the old id.
 * Check binding identity on actual JS, after decorators and type erasure.
 */
export function resourceImportBindingsMatch(
  path: string, source: string, output: string, specifiers: ReadonlySet<string>,
  requiredLocals: readonly string[] = [],
): boolean {
  const expected = importBindings(path, source);
  const actual = importBindings('output.js', output);
  if (requiredLocals.some(local => !expected.has(local) || !actual.has(local))) return false;
  const matched = new Set<string>();
  for (const [local, binding] of expected) {
    if (!specifiers.has(binding.specifier)) continue;
    const delivered = actual.get(local);
    if (delivered == null) continue;
    if (delivered.specifier !== binding.specifier || delivered.name !== binding.name) return false;
    matched.add(binding.specifier);
  }
  return matched.size === specifiers.size;
}

function importBindings(path: string, text: string) {
  const result = new Map<string, { readonly specifier: string; readonly name: string | null }>();
  for (const statement of ts.createSourceFile(path, text, ts.ScriptTarget.Latest).statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    if (clause.name) result.set(clause.name.text, { specifier, name: 'default' });
    const named = clause.namedBindings;
    if (!named) continue;
    if (ts.isNamespaceImport(named)) result.set(named.name.text, { specifier, name: null });
    else for (const item of named.elements) {
      if (!item.isTypeOnly) result.set(item.name.text, { specifier, name: (item.propertyName ?? item.name).text });
    }
  }
  return result;
}

/**
 * The bridge's default export is a DOM template, not the HTML loader's string. Check additional
 * consumers of the exact carrier import on the owning checker before retiring that generation.
 */
export function assertTemplateValueUse(
  typeSystem: SemanticApp['emission']['typeSystem'],
  handoff: TemplateCompilerCompiledHandoffValue,
): void {
  const attachment = handoff.address.sourceAttachment;
  if (attachment?.templateModuleRole !== CustomElementTemplateModuleRole.TemplateValue
    || attachment.templateSource == null) return;
  const file = attachment.carrier.sourceFilePath;
  const owner = typeSystem.forSourceFile(file);
  const source = owner.readProgramSourceFileByHostPath(file);
  if (source == null) return;
  const imports = new Map<string, ts.Symbol>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.importClause?.isTypeOnly !== false) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith('.') && !path.isAbsolute(specifier)) continue;
    if (path.relative(attachment.templateSource.sourceFilePath, path.resolve(path.dirname(file), specifier))) continue;
    const { name, namedBindings } = statement.importClause;
    const local = name ?? (namedBindings != null && ts.isNamedImports(namedBindings)
      ? namedBindings.elements.find(element => !element.isTypeOnly && element.propertyName?.text === 'default')?.name
      : undefined);
    if (local == null) continue;
    const symbol = owner.checker.getSymbolAtLocation(local);
    if (symbol != null) imports.set(local.text, symbol);
  }
  if (imports.size === 0) return;

  const { carrier } = attachment;
  let templateUse = false;
  let additional: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && imports.has(node.text)) {
      const parent = node.parent;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? owner.checker.getShorthandAssignmentValueSymbol(parent)
        : owner.checker.getSymbolAtLocation(node);
      if (symbol !== imports.get(node.text)) return;
      if (node.getStart(source) >= carrier.start && node.end <= carrier.end
        && (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent) && parent.initializer === node)
        && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) && parent.name.text === 'template') {
        templateUse = true;
      } else {
        additional ??= node;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!templateUse || additional == null) return;
  const site = diagnosticSiteForText(file, source.text, additional.getStart(source), additional.end);
  throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
    `${site.label}: '${additional.text}' also consumes the compiled template for '${handoff.resourceName}'. `
      + 'Its default export is a DOM template, not an HTML string. Use a separate ?raw import for independent text.',
    file, site);
}

export type AotSourceTransformErrorCode =
  | 'AOT_SOURCE_STALE'
  | 'AOT_SOURCE_UNSUPPORTED_CARRIER'
  | 'AOT_SOURCE_INVALID_PLAN';

export class AotSourceTransformError extends Error {
  public constructor(
    readonly code: AotSourceTransformErrorCode,
    message: string,
    readonly sourcePath: string,
    readonly resourceKey: string | null = null,
  ) {
    super(message);
    this.name = 'AotSourceTransformError';
  }
}

export interface AotSourceTransformSlice {
  readonly start: number;
  readonly end: number;
  readonly oldText: string;
}

export interface AotSourceTransformResourcePlan {
  readonly resourceKey: string;
  readonly compilerVariantKey: string;
  readonly definitionName: string;
  readonly carrierKind: ResourceCarrierKind;
  readonly carrier: AotSourceTransformSlice;
  readonly targetLocalName: string | null;
  readonly targetDeclaration: AotSourceTransformSlice | null;
  readonly payloadSpecifier: string;
  readonly payloadDigest: string;
}

export interface AotSourceTransformConfigurationPlan {
  /** Exact authored StandardConfiguration value expression to replace. */
  readonly value: AotSourceTransformSlice;
  /** Build-specific configuration module already produced by the build session. */
  readonly moduleSpecifier: string;
  readonly expectedDigest: string;
  readonly exportName: string;
}

export interface AotSourceTransformBrowserFacadePlan {
  /** Exact authored browser-facade reference to replace. */
  readonly reference: AotSourceTransformSlice;
  /** Build-specific configuration module that owns the AOT browser facade. */
  readonly moduleSpecifier: string;
  readonly expectedDigest: string;
  readonly exportName: string;
}

export interface AotSourceTransformRequest {
  readonly sourcePath: string;
  readonly code: string;
  readonly resources: readonly AotSourceTransformResourcePlan[];
  readonly configurations?: readonly AotSourceTransformConfigurationPlan[];
  readonly browserFacades?: readonly AotSourceTransformBrowserFacadePlan[];
  readonly runtimeModuleSpecifier?: string;
}

export interface AotTransformedResource {
  readonly resourceKey: string;
  readonly compilerVariantKey: string;
  readonly definitionName: string;
  readonly carrierKind: ResourceCarrierKind;
  readonly carrierStart: number;
  readonly carrierEnd: number;
  readonly payloadDigest: string;
  readonly payloadSpecifier: string;
}

export interface AotTransformedConfiguration {
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly moduleSpecifier: string;
  readonly expectedDigest: string;
  readonly exportName: string;
  readonly localName: string;
}

export interface AotTransformedBrowserFacade {
  readonly referenceStart: number;
  readonly referenceEnd: number;
  readonly moduleSpecifier: string;
  readonly expectedDigest: string;
  readonly exportName: string;
  readonly localName: string;
}

export interface AotSourceTransformArtifact {
  readonly sourcePath: string;
  readonly code: string;
  readonly map: AotRawSourceMap;
  readonly digest: string;
  /** Present only when resource patches need the shared compiler-patch runtime. */
  readonly runtimeModuleSpecifier: string | null;
  readonly resources: readonly AotTransformedResource[];
  readonly configurations: readonly AotTransformedConfiguration[];
  readonly browserFacades: readonly AotTransformedBrowserFacade[];
}

/** Apply resource-addressed compiler patches to one authored TS/JS module without reconstructing its metadata. */
export class AotSourceTransformEmitter {
  public emit(request: AotSourceTransformRequest): AotSourceTransformArtifact | null {
    const configurations = orderedConfigurations(request.configurations ?? []);
    const browserFacades = orderedBrowserFacades(request.browserFacades ?? []);
    if (request.resources.length === 0 && configurations.length === 0 && browserFacades.length === 0) return null;

    const sourceFile = ts.createSourceFile(
      request.sourcePath,
      request.code,
      ts.ScriptTarget.Latest,
      true,
      scriptKind(request.sourcePath),
    );
    const resources = orderedResources(request.resources);
    assertDistinctPlanIdentity(request.sourcePath, resources);
    assertRuntimeReplacementPlans(request.sourcePath, configurations, browserFacades);
    const usedNames = sourceIdentifierNames(sourceFile);
    const applyName = resources.length === 0
      ? null
      : allocateIdentifier('__auAotApply', usedNames);
    const patchNames = new Map(resources.map((resource, index) => [
      resource.compilerVariantKey,
      allocateIdentifier(`__auAotPatch${index}`, usedNames),
    ]));
    const configurationNames = new Map<string, string>();
    for (const configuration of configurations) {
      const key = configurationImportKey(configuration);
      if (!configurationNames.has(key)) {
        configurationNames.set(
          key,
          allocateIdentifier(`__auAotConfiguration${configurationNames.size}`, usedNames),
        );
      }
    }
    const browserFacadeNames = new Map<string, string>();
    for (const browserFacade of browserFacades) {
      const key = browserFacadeImportKey(browserFacade);
      if (!browserFacadeNames.has(key)) {
        browserFacadeNames.set(
          key,
          allocateIdentifier(`__auAotBrowserFacade${browserFacadeNames.size}`, usedNames),
        );
      }
    }
    const edits = new MagicString(request.code);
    const runtimeModuleSpecifier = resources.length === 0
      ? null
      : request.runtimeModuleSpecifier ?? AOT_RUNTIME_MODULE_SPECIFIER;
    const importText = [
      ...(runtimeModuleSpecifier == null || applyName == null
        ? []
        : [`import { applyCompiledCustomElement as ${applyName} } from ${JSON.stringify(runtimeModuleSpecifier)};`]),
      ...resources.map((resource) =>
        `import ${requireMap(patchNames, resource.compilerVariantKey, request.sourcePath)} from ${JSON.stringify(resource.payloadSpecifier)};`
      ),
      ...[...configurationNames.entries()].map(([key, localName]) => {
        const configuration = requireConfiguration(configurations, key, request.sourcePath);
        return `import { ${configuration.exportName} as ${localName} } from ${JSON.stringify(configuration.moduleSpecifier)};`;
      }),
      ...[...browserFacadeNames.entries()].map(([key, localName]) => {
        const browserFacade = requireBrowserFacade(browserFacades, key, request.sourcePath);
        return `import { ${browserFacade.exportName} as ${localName} } from ${JSON.stringify(browserFacade.moduleSpecifier)};`;
      }),
      '',
    ].join(detectNewline(request.code));
    edits.appendLeft(importInsertionOffset(sourceFile), importText);

    for (const configuration of configurations) {
      assertSlice(request.sourcePath, request.code, null, 'configuration value', configuration.value);
      edits.overwrite(
        configuration.value.start,
        configuration.value.end,
        requireMap(configurationNames, configurationImportKey(configuration), request.sourcePath),
      );
    }

    for (const browserFacade of browserFacades) {
      assertSlice(request.sourcePath, request.code, null, 'browser facade reference', browserFacade.reference);
      edits.overwrite(
        browserFacade.reference.start,
        browserFacade.reference.end,
        requireMap(browserFacadeNames, browserFacadeImportKey(browserFacade), request.sourcePath),
      );
    }

    const applyAfterDeclaration = new Map<number, string[]>();
    for (const resource of resources) {
      assertSlice(request.sourcePath, request.code, resource.resourceKey, 'carrier', resource.carrier);
      const patchName = requireMap(patchNames, resource.compilerVariantKey, request.sourcePath);
      switch (resource.carrierKind) {
        case ResourceCarrierKind.DefineCall:
          edits.prependLeft(resource.carrier.start, `${requireApplyName(applyName, request.sourcePath)}(`);
          edits.appendLeft(resource.carrier.end, `, ${patchName})`);
          break;
        case ResourceCarrierKind.Decorator:
        case ResourceCarrierKind.StaticAu:
        case ResourceCarrierKind.Convention: {
          const declaration = resource.targetDeclaration;
          const targetName = resource.targetLocalName;
          if (declaration == null || targetName == null || !isIdentifierText(targetName)) {
            throw unsupportedCarrier(
              request.sourcePath,
              resource,
              'AOT cannot attach a compiler patch to a carrier without one statically named target declaration.',
            );
          }
          assertSlice(request.sourcePath, request.code, resource.resourceKey, 'target declaration', declaration);
          const calls = applyAfterDeclaration.get(declaration.end) ?? [];
          calls.push(`${requireApplyName(applyName, request.sourcePath)}(${targetName}, ${patchName});`);
          applyAfterDeclaration.set(declaration.end, calls);
          break;
        }
        case ResourceCarrierKind.AttributePatternCreate:
          throw unsupportedCarrier(
            request.sourcePath,
            resource,
            'Attribute-pattern carriers cannot own custom-element compiler payloads.',
          );
      }
    }

    const newline = detectNewline(request.code);
    for (const [offset, calls] of [...applyAfterDeclaration].sort(([left], [right]) => left - right)) {
      edits.appendLeft(offset, `${newline}${calls.join(newline)}`);
    }

    const code = edits.toString();
    const generated = edits.generateMap({
      source: request.sourcePath,
      includeContent: true,
      hires: 'boundary',
    });
    const encoded = JSON.parse(generated.toString()) as {
      version: number;
      file?: string;
      sources: string[];
      sourcesContent?: (string | null)[];
      names: string[];
      mappings: string;
    };
    const map: AotRawSourceMap = {
      version: 3,
      file: request.sourcePath,
      sources: encoded.sources,
      sourcesContent: (encoded.sourcesContent ?? [request.code]).map((value) => value ?? ''),
      names: encoded.names,
      mappings: encoded.mappings,
    };
    return {
      sourcePath: request.sourcePath,
      code,
      map,
      digest: `sha256:${createHash('sha256').update(code).update('\0').update(JSON.stringify(map)).digest('hex')}`,
      runtimeModuleSpecifier,
      resources: resources.map((resource) => ({
        resourceKey: resource.resourceKey,
        compilerVariantKey: resource.compilerVariantKey,
        definitionName: resource.definitionName,
        carrierKind: resource.carrierKind,
        carrierStart: resource.carrier.start,
        carrierEnd: resource.carrier.end,
        payloadDigest: resource.payloadDigest,
        payloadSpecifier: resource.payloadSpecifier,
      })),
      configurations: configurations.map((configuration) => ({
        valueStart: configuration.value.start,
        valueEnd: configuration.value.end,
        moduleSpecifier: configuration.moduleSpecifier,
        expectedDigest: configuration.expectedDigest,
        exportName: configuration.exportName,
        localName: requireMap(
          configurationNames,
          configurationImportKey(configuration),
          request.sourcePath,
        ),
      })),
      browserFacades: browserFacades.map((browserFacade) => ({
        referenceStart: browserFacade.reference.start,
        referenceEnd: browserFacade.reference.end,
        moduleSpecifier: browserFacade.moduleSpecifier,
        expectedDigest: browserFacade.expectedDigest,
        exportName: browserFacade.exportName,
        localName: requireMap(
          browserFacadeNames,
          browserFacadeImportKey(browserFacade),
          request.sourcePath,
        ),
      })),
    };
  }
}

function orderedResources(
  resources: readonly AotSourceTransformResourcePlan[],
): readonly AotSourceTransformResourcePlan[] {
  return [...resources].sort((left, right) =>
    left.carrier.start - right.carrier.start
    || right.carrier.end - left.carrier.end
    || left.compilerVariantKey.localeCompare(right.compilerVariantKey)
  );
}

function orderedConfigurations(
  configurations: readonly AotSourceTransformConfigurationPlan[],
): readonly AotSourceTransformConfigurationPlan[] {
  return [...configurations].sort((left, right) =>
    left.value.start - right.value.start
    || right.value.end - left.value.end
    || left.moduleSpecifier.localeCompare(right.moduleSpecifier)
    || left.exportName.localeCompare(right.exportName)
  );
}

function orderedBrowserFacades(
  browserFacades: readonly AotSourceTransformBrowserFacadePlan[],
): readonly AotSourceTransformBrowserFacadePlan[] {
  return [...browserFacades].sort((left, right) =>
    left.reference.start - right.reference.start
    || right.reference.end - left.reference.end
    || left.moduleSpecifier.localeCompare(right.moduleSpecifier)
    || left.exportName.localeCompare(right.exportName)
  );
}

function assertDistinctPlanIdentity(
  sourcePath: string,
  resources: readonly AotSourceTransformResourcePlan[],
): void {
  const resourceKeys = new Set<string>();
  const variantKeys = new Set<string>();
  for (const resource of resources) {
    if (resourceKeys.has(resource.resourceKey)) {
      throw invalidPlan(sourcePath, resource.resourceKey, `Duplicate resource key '${resource.resourceKey}'.`);
    }
    if (variantKeys.has(resource.compilerVariantKey)) {
      throw invalidPlan(sourcePath, resource.resourceKey, `Duplicate compiler variant '${resource.compilerVariantKey}'.`);
    }
    resourceKeys.add(resource.resourceKey);
    variantKeys.add(resource.compilerVariantKey);
  }
}

function assertRuntimeReplacementPlans(
  sourcePath: string,
  configurations: readonly AotSourceTransformConfigurationPlan[],
  browserFacades: readonly AotSourceTransformBrowserFacadePlan[],
): void {
  const moduleDigests = new Map<string, string>();
  for (const configuration of configurations) {
    assertRuntimeModuleReference(sourcePath, 'configuration', configuration, moduleDigests);
  }
  for (const browserFacade of browserFacades) {
    assertRuntimeModuleReference(sourcePath, 'browser facade', browserFacade, moduleDigests);
  }

  const replacements = [
    ...configurations.map((configuration) => ({ kind: 'configuration', slice: configuration.value })),
    ...browserFacades.map((browserFacade) => ({ kind: 'browser facade', slice: browserFacade.reference })),
  ].sort((left, right) =>
    left.slice.start - right.slice.start
    || right.slice.end - left.slice.end
    || left.kind.localeCompare(right.kind)
  );
  let previous: typeof replacements[number] | undefined;
  for (const replacement of replacements) {
    if (previous != null && previous.slice.end > replacement.slice.start) {
      throw invalidPlan(
        sourcePath,
        null,
        `AOT ${previous.kind} and ${replacement.kind} replacement slices overlap.`,
      );
    }
    previous = replacement;
  }
}

function assertRuntimeModuleReference(
  sourcePath: string,
  kind: 'configuration' | 'browser facade',
  reference: Pick<AotSourceTransformConfigurationPlan, 'moduleSpecifier' | 'expectedDigest' | 'exportName'>,
  moduleDigests: Map<string, string>,
): void {
  if (
    reference.moduleSpecifier.trim().length === 0
    || reference.expectedDigest.trim().length === 0
    || !isIdentifierText(reference.exportName)
  ) {
    throw invalidPlan(sourcePath, null, `AOT ${kind} plans require a module specifier, digest, and identifier export name.`);
  }
  const digest = moduleDigests.get(reference.moduleSpecifier);
  if (digest != null && digest !== reference.expectedDigest) {
    throw invalidPlan(
      sourcePath,
      null,
      `AOT runtime module '${reference.moduleSpecifier}' has conflicting expected digests.`,
    );
  }
  moduleDigests.set(reference.moduleSpecifier, reference.expectedDigest);
}

function assertSlice(
  sourcePath: string,
  code: string,
  resourceKey: string | null,
  label: string,
  slice: AotSourceTransformSlice,
): void {
  if (
    !Number.isInteger(slice.start)
    || !Number.isInteger(slice.end)
    || slice.start < 0
    || slice.end < slice.start
    || slice.end > code.length
    || code.slice(slice.start, slice.end) !== slice.oldText
  ) {
    throw new AotSourceTransformError(
      'AOT_SOURCE_STALE',
      `AOT ${label} source for '${resourceKey ?? 'configuration'}' no longer matches '${sourcePath}'.`,
      sourcePath,
      resourceKey,
    );
  }
}

function sourceIdentifierNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function allocateIdentifier(preferred: string, used: Set<string>): string {
  let candidate = preferred;
  let suffix = 0;
  while (used.has(candidate)) candidate = `${preferred}${++suffix}`;
  used.add(candidate);
  return candidate;
}

function importInsertionOffset(sourceFile: ts.SourceFile): number {
  const imports = sourceFile.statements.filter(ts.isImportDeclaration);
  if (imports.length > 0) {
    const last = imports[imports.length - 1]!;
    const text = sourceFile.text;
    let offset = last.getEnd();
    while (offset < text.length && (text[offset] === '\r' || text[offset] === '\n')) offset++;
    return offset;
  }
  return sourceFile.text.startsWith('#!')
    ? (sourceFile.text.indexOf('\n') < 0 ? sourceFile.text.length : sourceFile.text.indexOf('\n') + 1)
    : 0;
}

function scriptKind(sourcePath: string): ts.ScriptKind {
  const normalized = sourcePath.toLowerCase().split('?', 1)[0]!;
  if (normalized.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (normalized.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (normalized.endsWith('.js') || normalized.endsWith('.mjs') || normalized.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isIdentifierText(value: string): boolean {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, value);
  return scanner.scan() === ts.SyntaxKind.Identifier && scanner.scan() === ts.SyntaxKind.EndOfFileToken;
}

function detectNewline(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function requireMap<TKey, TValue>(values: ReadonlyMap<TKey, TValue>, key: TKey, sourcePath: string): TValue {
  const value = values.get(key);
  if (value == null) throw invalidPlan(sourcePath, null, `AOT source transform cannot resolve '${String(key)}'.`);
  return value;
}

function configurationImportKey(configuration: AotSourceTransformConfigurationPlan): string {
  return `${configuration.moduleSpecifier}\0${configuration.exportName}`;
}

function browserFacadeImportKey(browserFacade: AotSourceTransformBrowserFacadePlan): string {
  return `${browserFacade.moduleSpecifier}\0${browserFacade.exportName}`;
}

function requireConfiguration(
  configurations: readonly AotSourceTransformConfigurationPlan[],
  key: string,
  sourcePath: string,
): AotSourceTransformConfigurationPlan {
  const configuration = configurations.find((candidate) => configurationImportKey(candidate) === key);
  if (configuration == null) {
    throw invalidPlan(sourcePath, null, `AOT source transform cannot resolve configuration import '${key}'.`);
  }
  return configuration;
}

function requireBrowserFacade(
  browserFacades: readonly AotSourceTransformBrowserFacadePlan[],
  key: string,
  sourcePath: string,
): AotSourceTransformBrowserFacadePlan {
  const browserFacade = browserFacades.find((candidate) => browserFacadeImportKey(candidate) === key);
  if (browserFacade == null) {
    throw invalidPlan(sourcePath, null, `AOT source transform cannot resolve browser facade import '${key}'.`);
  }
  return browserFacade;
}

function requireApplyName(value: string | null, sourcePath: string): string {
  if (value == null) throw invalidPlan(sourcePath, null, 'AOT resource transform has no runtime apply binding.');
  return value;
}

function unsupportedCarrier(
  sourcePath: string,
  resource: AotSourceTransformResourcePlan,
  message: string,
): AotSourceTransformError {
  return new AotSourceTransformError(
    'AOT_SOURCE_UNSUPPORTED_CARRIER',
    message,
    sourcePath,
    resource.resourceKey,
  );
}

function invalidPlan(sourcePath: string, resourceKey: string | null, message: string): AotSourceTransformError {
  return new AotSourceTransformError('AOT_SOURCE_INVALID_PLAN', message, sourcePath, resourceKey);
}
