import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import type { SemanticFrameworkSelection } from '../framework/versions.js';
import {
  closedObservationOptions, hasObservationOwner, legacyObservationApi, observationImport, untrustedObservationImport,
} from './rc-observation-authority.js';
import type { AddressHandle } from '../kernel/handles.js';
import {
  readImportedExportName,
  readSourceImportBindings,
  type SourceImportBindings,
} from '../evaluation/import-bindings.js';
import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  decoratedTargetName,
  sourceDecoratorTargetKind,
} from '../type-system/decorator-target.js';
import {
  ComputedObservationDependencyMode,
  ComputedObservationMemberKind,
} from './computed-observation.js';
import {
  computedDependencyRead,
  isNullishDependencyConfigValue,
  propertyKeyRead,
  type ComputedDependencyKeyRead,
  type ComputedDependencyRead,
} from './computed-dependency-config.js';

export const AURELIA_COMPUTED_DECORATOR_MODULES = new Set([
  'aurelia',
  '@aurelia/runtime',
]);

export const AURELIA_COMPUTED_DECORATOR_EXPORTS = new Set([
  'computed',
]);

export interface ComputedObservationSite {
  readonly sourcePath: string;
  readonly sourceFileAddressHandle: AddressHandle;
  readonly start: number;
  readonly end: number;
  readonly decoratorName: string;
  readonly memberKind: ComputedObservationMemberKind;
  readonly memberName: string | null;
  readonly dependencyMode: ComputedObservationDependencyMode;
  readonly dependencyKeys: readonly string[];
  readonly dependencyFunctionCount: number;
  readonly flush: 'sync' | 'async';
  readonly deep: boolean | null;
}

export interface ComputedDecoratorRead {
  readonly decoratorName: string;
  readonly call: ts.CallExpression | null;
  readonly directDecorator: boolean;
}

export function readComputedObservationSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework?: SemanticFrameworkSelection,
): readonly ComputedObservationSite[] {
  return project.sourceFiles.flatMap((source) => {
    const sourceFile = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (sourceFile == null || sourceFile.isDeclarationFile) return [];
    return readSourceFileComputedObservationSites(
      source.path, source.addressHandle, sourceFile, typeSystem.forSourceFile(sourceFile.fileName).checker,
      framework, !project.compilerOptions.optionsForFile(sourceFile.fileName).experimentalDecorators,
    );
  });
}

function readSourceFileComputedObservationSites(
  sourcePath: string,
  sourceFileAddressHandle: AddressHandle,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
  standardDecorators: boolean,
): readonly ComputedObservationSite[] {
  const bindings = readSourceImportBindings(
    sourceFile,
    AURELIA_COMPUTED_DECORATOR_MODULES,
    AURELIA_COMPUTED_DECORATOR_EXPORTS,
    checker,
  );
  const sites: ComputedObservationSite[] = [];
  const visit = (node: ts.Node): void => {
    const targetKind = sourceDecoratorTargetKind(node);
    const memberKind = computedMemberKind(targetKind);
    if (memberKind != null && ts.canHaveDecorators(node)) {
      for (const { decorator, computed, unverified } of observationDecorators(node, bindings, checker, framework)) {
        if (computed == null || unverified) continue;
        const api = computed.call?.expression ?? decorator.expression;
        if (standardDecorators && memberKind === ComputedObservationMemberKind.Method
          && legacyObservationApi(api, checker, framework, 'computed-method')) continue;
        const dependency = memberKind === ComputedObservationMemberKind.Getter
          ? computedGetterObservation(computed, checker, standardDecorators ? framework : undefined).dependency
          : readComputedDependency(computed, memberKind);
        sites.push({
          sourcePath,
          sourceFileAddressHandle,
          start: decorator.getStart(sourceFile),
          end: decorator.end,
          decoratorName: computed.decoratorName,
          memberKind,
          memberName: decoratedTargetName(node),
          dependencyMode: dependency.dependencyMode,
          dependencyKeys: dependency.dependencyKeys,
          dependencyFunctionCount: dependency.dependencyFunctionCount,
          flush: dependency.flush,
          deep: dependency.deep,
        });
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

function computedMemberKind(
  targetKind: string | null,
): ComputedObservationMemberKind | null {
  if (targetKind === 'getter') {
    return ComputedObservationMemberKind.Getter;
  }
  if (targetKind === 'method') {
    return ComputedObservationMemberKind.Method;
  }
  return null;
}

const metadataModules = new Set(['aurelia', '@aurelia/runtime-html']);
/** Standard decorators run bottom-up. On a getter the first authored
 * @computed writes its dependency metadata last, replacing the whole list.
 * Method decorators have their own contracts (including @astTrack). */
export function observationDecorators(
  node: ts.HasDecorators,
  bindings: SourceImportBindings,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
) {
  const decorators = (ts.getDecorators(node) ?? []).map(decorator => {
    const computed = readComputedDecorator(decorator, bindings);
    const unverified = computed != null
      && untrustedObservationImport(computed.call?.expression ?? decorator.expression, checker, framework);
    return { decorator, computed, unverified };
  });
  if (!ts.isGetAccessorDeclaration(node)) return decorators;
  const effective = decorators.find(row => row.computed != null);
  if (!effective) return [];
  // A second getter decorator is a wrapper, not just another assignment
  // to the method marker. The inner getter can read from the raw instance.
  // Keep the outer explicit key list, but don't project a proxy through it.
  const otherGetter = decorators.some(row => row !== effective && row.computed != null);
  const wrapped = otherGetter && (effective.computed!.call?.arguments.length === 0
    || readComputedDependency(effective.computed!, ComputedObservationMemberKind.Getter)
      .dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack);
  const unverified = wrapped || decorators.some(row => {
    if (row.computed) return row.unverified;
    // A framework bindable publishes metadata, not a replacement getter.
    const value = unwrapExpression(row.decorator.expression);
    const api = ts.isCallExpression(value) ? value.expression : value;
    return checkerValueImportName(api, checker, metadataModules) !== 'bindable';
  });
  return [{ ...effective, unverified }];
}

export function readComputedDecorator(
  decorator: ts.Decorator,
  bindings: SourceImportBindings,
): ComputedDecoratorRead | null {
  const expression = unwrapExpression(decorator.expression);
  if (ts.isCallExpression(expression)) {
    return readImportedExportName(expression.expression, bindings, true) === 'computed'
      ? {
        decoratorName: 'computed',
        call: expression,
        directDecorator: false,
      }
      : null;
  }
  return readImportedExportName(expression, bindings, true) === 'computed'
    ? {
      decoratorName: 'computed',
      call: null,
      directDecorator: true,
    }
    : null;
}

/** RC.0 stores an empty dependency list as metadata but does not install
 * a getter-owned observer. ObserverLocator then observes ordinary reads. */
export function computedGetterObservation(
  decorator: ComputedDecoratorRead,
  checker: ts.TypeChecker,
  framework: SemanticFrameworkSelection | undefined,
): { dependency: ComputedDependencyRead; accessor: boolean; normalizedSelector?: boolean } {
  const dependency = readComputedDependency(decorator, ComputedObservationMemberKind.Getter);
  const config = decorator.call?.arguments[0];
  if (config && ts.isObjectLiteralExpression(unwrapExpression(config)) && !closedObservationOptions(unwrapExpression(config))) {
    return { dependency: computedDependencyRead(ComputedObservationDependencyMode.Open), accessor: false };
  }
  const options = framework?.rules.find(rule => rule.id === 'computed-getter-options');
  if (framework && options && decorator.call && (config == null || configuredGetterSelector(decorator, dependency))) {
    // All three RCs install a non-tracking dependency for @computed().
    // Configured selectors can fail during subscription, unlike shorthand selectors.
    const declaration = observationImport(decorator.call.expression, checker);
    const normalized = options.state === 'enabled' && (options.basis === 'explicit'
      || (declaration != null && hasObservationOwner(declaration, framework)));
    if (config == null) {
      return { dependency: computedDependencyRead(normalized
        ? ComputedObservationDependencyMode.ProxyAutoTrack : ComputedObservationDependencyMode.Open), accessor: false };
    }
    // Preserve the selector as source evidence even where observation can
    // fail. Only a normalized options object closes observer construction.
    return { dependency, accessor: false, normalizedSelector: normalized };
  }
  if (decorator.call != null && config != null && closedObservationOptions(unwrapExpression(config))
    && legacyObservationApi(decorator.call.expression, checker, framework, 'computed-empty-deps')) {
    if (dependency.dependencyMode === ComputedObservationDependencyMode.Disabled) {
      return {
        dependency: computedDependencyRead(ComputedObservationDependencyMode.ProxyAutoTrack, [], dependency.flush, dependency.deep),
        accessor: true,
      };
    }
    if (dependency.dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack) return { dependency, accessor: true };
  }
  return { dependency, accessor: false };
}

export function configuredGetterSelector(decorator: ComputedDecoratorRead, dependency: ComputedDependencyRead): boolean {
  const options = decorator.call?.arguments[0];
  if (!options || dependency.dependencyMode !== ComputedObservationDependencyMode.DependencyFunction) return false;
  const object = unwrapExpression(options);
  if (!ts.isObjectLiteralExpression(object)) return false;
  const deps = readPropertyInitializer(object, 'deps');
  return deps != null && dependency.dependencyFunctions.some(fn => fn === unwrapExpression(deps));
}

export function readComputedDependency(
  decorator: ComputedDecoratorRead,
  memberKind: ComputedObservationMemberKind,
): ComputedDependencyRead {
  if (decorator.directDecorator) {
    return computedDependencyRead(
      memberKind === ComputedObservationMemberKind.Method
        ? ComputedObservationDependencyMode.ProxyAutoTrack
        : ComputedObservationDependencyMode.Open,
      [],
    );
  }

  const args: readonly ts.Expression[] = decorator.call?.arguments ?? [];
  if (args.length === 0) {
    return computedDependencyRead(
      memberKind === ComputedObservationMemberKind.Method
        ? ComputedObservationDependencyMode.ProxyAutoTrack
        : ComputedObservationDependencyMode.Open,
      [],
    );
  }

  const firstArgument = args[0];
  if (firstArgument == null) {
    return computedDependencyRead(ComputedObservationDependencyMode.Disabled, []);
  }
  const first = unwrapExpression(firstArgument);
  if (isNullishDependencyConfigValue(first)) {
    return computedDependencyRead(ComputedObservationDependencyMode.ProxyAutoTrack, []);
  }
  if (ts.isObjectLiteralExpression(first)) {
    // The getter comparison still needs to know whether a selector or
    // empty list was written even when overrides keep its state open.
    if (memberKind === ComputedObservationMemberKind.Method && !closedObservationOptions(first)) {
      return computedDependencyRead(ComputedObservationDependencyMode.Open);
    }
    return readComputedObjectConfig(first);
  }
  if (ts.isFunctionExpression(first) || ts.isArrowFunction(first)) {
    return computedDependencyRead(ComputedObservationDependencyMode.DependencyFunction, [], 'async', null, [first]);
  }
  return readComputedPropertyKeyArguments(args);
}

function readComputedObjectConfig(
  expression: ts.ObjectLiteralExpression,
): ComputedDependencyRead {
  const deps = readPropertyInitializer(expression, 'deps');
  const flush = readFlush(expression);
  const deep = readDeep(expression);
  if (deps == null) {
    return computedDependencyRead(ComputedObservationDependencyMode.ProxyAutoTrack, [], flush, deep);
  }
  const unwrapped = unwrapExpression(deps);
  if (isNullishDependencyConfigValue(unwrapped)) {
    return computedDependencyRead(ComputedObservationDependencyMode.ProxyAutoTrack, [], flush, deep);
  }
  if (ts.isArrayLiteralExpression(unwrapped)) {
    return readComputedDependencyArray(unwrapped, flush, deep);
  }
  if (ts.isFunctionExpression(unwrapped) || ts.isArrowFunction(unwrapped)) {
    return computedDependencyRead(ComputedObservationDependencyMode.DependencyFunction, [], flush, deep, [unwrapped]);
  }
  return computedDependencyRead(ComputedObservationDependencyMode.Open, [], flush, deep);
}

function readComputedPropertyKeyArguments(
  args: readonly ts.Expression[],
): ComputedDependencyRead {
  return readComputedDependencyExpressions(args.map((arg) => unwrapExpression(arg)));
}

function readComputedDependencyArray(
  expression: ts.ArrayLiteralExpression,
  flush: 'sync' | 'async',
  deep: boolean | null,
): ComputedDependencyRead {
  return readComputedDependencyExpressions(
    expression.elements.map((element) => unwrapExpression(element)),
    flush,
    deep,
  );
}

function readComputedDependencyExpressions(
  expressions: readonly ts.Expression[],
  flush: 'sync' | 'async' = 'async',
  deep: boolean | null = null,
): ComputedDependencyRead {
  const keyReads: ComputedDependencyKeyRead[] = [];
  const dependencyFunctions: ts.FunctionLikeDeclaration[] = [];
  let sawOpen = false;
  for (const expression of expressions) {
    const keyRead = propertyKeyRead(expression);
    if (keyRead != null) {
      keyReads.push(keyRead);
      continue;
    }
    if (ts.isFunctionExpression(expression) || ts.isArrowFunction(expression)) {
      dependencyFunctions.push(expression);
      continue;
    }
    sawOpen = true;
  }
  if (sawOpen) {
    return computedDependencyRead(ComputedObservationDependencyMode.Open, keyReads, flush, deep, dependencyFunctions);
  }
  if (keyReads.length === 0 && dependencyFunctions.length === 0) {
    return computedDependencyRead(ComputedObservationDependencyMode.Disabled, [], flush, deep);
  }
  return computedDependencyRead(
    dependencyFunctions.length > 0
      ? ComputedObservationDependencyMode.DependencyFunction
      : ComputedObservationDependencyMode.ExplicitPropertyKeys,
    keyReads,
    flush,
    deep,
    dependencyFunctions,
  );
}

function readPropertyInitializer(
  expression: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | null {
  for (const property of expression.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    if (readPropertyName(property.name) === name) {
      return property.initializer;
    }
  }
  return null;
}

function readFlush(
  expression: ts.ObjectLiteralExpression,
): 'sync' | 'async' {
  const value = readPropertyInitializer(expression, 'flush');
  const text = value == null ? null : propertyKeyText(unwrapExpression(value));
  return text === 'sync' ? 'sync' : 'async';
}

function readDeep(
  expression: ts.ObjectLiteralExpression,
): boolean | null {
  const value = readPropertyInitializer(expression, 'deep');
  if (value == null) {
    return null;
  }
  const unwrapped = unwrapExpression(value);
  if (unwrapped.kind === ts.SyntaxKind.TrueKeyword) {
    return true;
  }
  if (unwrapped.kind === ts.SyntaxKind.FalseKeyword) {
    return false;
  }
  return null;
}

function propertyKeyText(expression: ts.Expression): string | null {
  return propertyKeyRead(expression)?.key ?? null;
}
