import ts from 'typescript';
import {
  authoredStringLiteralNode,
  readStaticStringArrayEntries,
  readStaticStringValue,
} from '../evaluation/expression-reader.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import { EvaluationValueKind } from '../evaluation/values.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { StaticCallableTarget } from '../evaluation/function-execution.js';
import {
  CustomElementCaptureDefinition,
  CustomElementCaptureKind,
  ShadowOptionsDefinition,
  ShadowRootMode,
} from './custom-element-definition.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import { hasMetadataDecoratorOwner, readDecoratorCalleeName } from './resource-field-readers.js';
import { hasResourceDecoratorOwner, observeClassMetadata } from './metadata-inheritance.js';
import {
  ResourceDependencyReference,
  ResourceDependencyReferenceKind,
  ResourceRegistryDependencyKind,
  type ResourceTargetReference,
} from './resource-reference.js';
import {
  ConvergenceOpen,
  convergenceOpenForReadPressure,
  convergenceReasonKindsForRead,
  decoratorCallNamed,
  decoratorIdentifierNamed,
  memberName,
  readStaticClassPropertyValue,
  targetReferenceForFunction,
} from './resource-convergence-support.js';
import { ResourceAliasObservation } from './resource-observation.js';

export interface AliasAnnotationRead {
  /** Class-level `@alias(...)` values in framework annotation priority position. */
  readonly aliases: readonly ResourceAliasObservation[];
  /** Alias decorators that exist but did not close to static string arguments. */
  readonly open: readonly ConvergenceOpen[];
}

export interface CustomElementMetadataAnnotationRead {
  /** `@alias(...)` values shared by Aurelia resource kinds. */
  readonly aliases: readonly ResourceAliasObservation[];
  /** `@capture(...)` / `@capture()` metadata, when statically visible. */
  readonly capture: CustomElementCaptureDefinition | null;
  /** Exact candidate-local closure retained while reading a capture predicate annotation. */
  readonly captureCallableTarget: StaticCallableTarget | null;
  /** Source node for the capture annotation that supplied the current value. */
  readonly captureSourceNode: ts.Node | null;
  /** `@containerless` / `@containerless()` metadata, when present. */
  readonly containerless: boolean | null;
  /** Source node for the containerless annotation that supplied the current value. */
  readonly containerlessSourceNode: ts.Node | null;
  /** `@useShadowDOM(...)` metadata, when statically visible. */
  readonly shadowOptions: ShadowOptionsDefinition | null;
  /** Source node for the shadow annotation that supplied the current value. */
  readonly shadowOptionsSourceNode: ts.Node | null;
  /** Registry dependencies contributed by resource metadata decorators such as `@children` and `@slotted`. */
  readonly dependencies: readonly ResourceDependencyReference[];
  /** Winning @children registrations only. Hydration validates the queries, not declaration alone. */
  readonly children: readonly ts.Decorator[];
  /** Metadata decorators that exist but did not close to static resource facts. */
  readonly open: readonly ConvergenceOpen[];
}

export function readAliasMetadataAnnotations(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase | null,
): AliasAnnotationRead {
  if (targetClass == null) {
    return { aliases: [], open: [] };
  }
  const aliases: ResourceAliasObservation[] = [];
  const open: ConvergenceOpen[] = [];
  for (const decorator of classDecorators(targetClass)) {
    const call = decorator.expression;
    if (!ts.isCallExpression(call) || readDecoratorCalleeName(decorator, context) !== 'alias') {
      continue;
    }
    for (const argument of call.arguments) {
      const read = context.expressionReader.evaluateExpression(argument);
      const value = read.value;
      const alias = value == null ? null : readStaticStringValue(value);
      if (alias == null || value == null) {
        open.push(new ConvergenceOpen(
          '@alias(...) argument did not close to a static string.',
          argument,
          convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceAnnotationOpen]),
        ));
        continue;
      }
      aliases.push(new ResourceAliasObservation(
        alias,
        authoredStringLiteralNode(value, value.node, argument),
      ));
    }
  }
  return { aliases, open };
}

/** Read class-side alias metadata without discarding directly authored array-entry tokens. */
export function readStaticAliasMetadata(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase | null,
): AliasAnnotationRead {
  if (targetClass == null) {
    return { aliases: [], open: [] };
  }
  const read = readStaticClassPropertyValue(context, targetClass, 'aliases');
  if (read == null) {
    return { aliases: [], open: [] };
  }
  if (read.value == null) {
    return {
      aliases: [],
      open: [new ConvergenceOpen(
        'Static resource aliases evaluation did not produce a value.',
        read.node ?? targetClass,
        convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceAnnotationOpen]),
      )],
    };
  }
  if (read.value.kind === EvaluationValueKind.Undefined || read.value.kind === EvaluationValueKind.Null) {
    return {
      aliases: [],
      open: convergenceOpenForReadPressure('Static resource aliases evaluation remained open.', read),
    };
  }
  const entries = readStaticStringArrayEntries(read.value, read.node);
  return entries == null
    ? {
        aliases: [],
        open: [new ConvergenceOpen(
          'Static resource aliases did not close to a string array.',
          read.node ?? targetClass,
          convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceAnnotationOpen]),
        )],
      }
    : {
        aliases: entries.map((entry) => new ResourceAliasObservation(entry.value, entry.valueNode)),
        open: [],
      };
}

/** Merge framework-priority alias sources while preserving the winning authored token. */
export function mergeResourceAliasObservations(
  ...aliasLists: readonly (readonly ResourceAliasObservation[])[]
): readonly ResourceAliasObservation[] {
  const seen = new Set<string>();
  const result: ResourceAliasObservation[] = [];
  for (const aliases of aliasLists) {
    for (const alias of aliases) {
      if (seen.has(alias.name)) {
        continue;
      }
      seen.add(alias.name);
      result.push(alias);
    }
  }
  return result;
}

export function readCustomElementMetadataAnnotations(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase | null,
): CustomElementMetadataAnnotationRead {
  if (targetClass == null) {
    return emptyCustomElementMetadataAnnotationRead();
  }

  const aliases = readAliasMetadataAnnotations(context, targetClass);
  const open: ConvergenceOpen[] = [...aliases.open];
  let capture: CustomElementCaptureDefinition | null = null;
  let captureCallableTarget: StaticCallableTarget | null = null;
  let captureSourceNode: ts.Node | null = null;
  let containerless: boolean | null = null;
  let containerlessSourceNode: ts.Node | null = null;
  let shadowOptions: ShadowOptionsDefinition | null = null;
  let shadowOptionsSourceNode: ts.Node | null = null;
  const hooks = readCustomElementDependencyMetadataAnnotations(context, targetClass, open);

  for (const decorator of classDecorators(targetClass)) {
    if (decoratorIdentifierNamed(decorator, 'containerless') || decoratorCallNamed(decorator, 'containerless') != null) {
      containerless = true;
      containerlessSourceNode = decorator;
      continue;
    }

    const shadowCall = decoratorCallNamed(decorator, 'useShadowDOM');
    if (decoratorIdentifierNamed(decorator, 'useShadowDOM') || shadowCall != null) {
      const shadowRead = readShadowDomAnnotation(context, shadowCall);
      shadowOptions = shadowRead.shadowOptions;
      shadowOptionsSourceNode = shadowRead.sourceNode ?? decorator;
      if (shadowRead.open != null) {
        open.push(shadowRead.open);
      }
      continue;
    }

    const captureCall = decoratorCallNamed(decorator, 'capture');
    if (captureCall != null) {
      const captureRead = readCaptureAnnotation(context, captureCall);
      capture = captureRead.capture;
      captureCallableTarget = captureRead.callableTarget;
      captureSourceNode = captureRead.sourceNode ?? decorator;
      if (captureRead.open != null) {
        open.push(captureRead.open);
      }
    }
  }

  return {
    aliases: aliases.aliases,
    capture,
    captureCallableTarget,
    captureSourceNode,
    containerless,
    containerlessSourceNode,
    shadowOptions,
    shadowOptionsSourceNode,
    dependencies: hooks.map(hook => hook.dependency),
    children: hooks.filter(hook => hook.dependency.registryKind === ResourceRegistryDependencyKind.ChildrenLifecycleHooks)
      .map(hook => hook.decorator),
    open,
  };
}

function emptyCustomElementMetadataAnnotationRead(): CustomElementMetadataAnnotationRead {
  return {
    aliases: [],
    capture: null,
    captureCallableTarget: null,
    captureSourceNode: null,
    containerless: null,
    containerlessSourceNode: null,
    shadowOptions: null,
    shadowOptionsSourceNode: null,
    dependencies: [],
    children: [],
    open: [],
  };
}

interface ContentHook {
  readonly dependency: ResourceDependencyReference;
  readonly decorator: ts.Decorator;
}

function readCustomElementDependencyMetadataAnnotations(
  context: ResourceRecognitionContext,
  targetClass: ts.ClassLikeDeclarationBase,
  open: ConvergenceOpen[],
): readonly ContentHook[] {
  const chain = context.typeSystem?.readClassPrototypeChain(targetClass) ?? [targetClass];
  const ordered: ContentHook[] = [];
  const fields = new Map<string, ContentHook>();
  const mode = context.metadata?.contentInheritance;
  const name = targetClass.name?.text ?? 'the component';
  let inherited = false;
  const siblings = chain[1] && mode ? context.earlierSiblings(chain[1], targetClass) : [];
  for (const owner of [...chain.slice(1).reverse(), ...siblings, targetClass]) {
    const sibling = owner !== targetClass && !chain.includes(owner);
    if (sibling && !inherited) continue;
    const source = context.readAdmittedNodeContext(owner);
    if (!source) continue;
    for (const member of owner.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      const property = memberName(member);
      if (property == null) continue;
      // Decorators on one field are applied bottom-up.
      for (const decorator of [...ts.getDecorators(member) ?? []].reverse()) {
        const kind = readDecoratorCalleeName(decorator, source);
        if (kind !== 'children' && kind !== 'slotted') continue;
        const sameOwner = source.metadataOwner === context.metadataOwner && hasMetadataDecoratorOwner(source, decorator)
          && hasResourceDecoratorOwner(context, targetClass);
        if (sibling) {
          observeClassMetadata(context, 'content-observer-inheritance', decorator, targetClass,
            sameOwner && mode ? mode : 'unknown',
            `The earlier @${kind} registration on '${property}' can also run on ${name} through shared metadata.`,
            `The earlier sibling does not supply an observer for '${property}' to ${name}.`);
          if (!sameOwner || mode !== 'disabled') continue;
        } else if (owner !== targetClass) {
          if (!sameOwner || !mode || mode === 'unknown') {
            observeClassMetadata(context, 'content-observer-inheritance', decorator, targetClass, 'unknown', '', '');
            open.push(new ConvergenceOpen('Cannot verify the inherited content observer owner.', decorator,
              [OpenSeamReasonKind.ResourceAnnotationOpen]));
            continue;
          }
          inherited = true;
        } else if (inherited || fields.has(property)) {
          const replacement = fields.has(property);
          observeClassMetadata(context, 'content-observer-inheritance', decorator, targetClass,
            sameOwner && mode ? mode : 'unknown',
            replacement ? `Multiple observers can be installed on ${name}.${property}. Check which one supplies the field.`
              : `Adding @${kind} on ${name}.${property} can also register it on a sibling through shared metadata.`,
            replacement ? `@${kind} replaces the previous observer on ${name}.${property}.`
              : `The observer for ${name}.${property} stays local. Other fields retain their inherited observers.`);
        }
        const callback = contentCallback(source, decorator);
        const dependency = kind === 'children'
          ? frameworkRegistryDependency(ResourceRegistryDependencyKind.ChildrenLifecycleHooks, 'ChildrenLifecycleHooks', property, callback)
          : frameworkRegistryDependency(ResourceRegistryDependencyKind.SlottedLifecycleHooks, 'SlottedLifecycleHooks', property, callback);
        const hook = { dependency, decorator };
        fields.set(property, hook);
        ordered.push(hook);
      }
    }
  }
  return mode === 'enabled' ? [...fields.values()] : ordered;
}

function contentCallback(context: ResourceRecognitionContext, decorator: ts.Decorator): string | null | undefined {
  const expression = unwrapExpression(decorator.expression);
  const options = ts.isCallExpression(expression) ? expression.arguments[0] : null;
  if (!options || ts.isStringLiteralLike(options)) return undefined;
  const read = context.expressionReader.readObjectProperty(options, 'callback');
  if (read.abruptCompletion || read.openSeams.length) return null;
  const value = read.value;
  if (!value || value.kind === EvaluationValueKind.Undefined || value.kind === EvaluationValueKind.Null) {
    const config = context.expressionReader.evaluateExpression(options).value;
    return config?.kind === EvaluationValueKind.Object || config?.kind === EvaluationValueKind.String ? undefined : null;
  }
  return readStaticStringValue(value) || null;
}

function frameworkRegistryDependency(
  registryKind: ResourceRegistryDependencyKind,
  keyName: string,
  localName: string,
  callback: string | null | undefined,
): ResourceDependencyReference {
  return new ResourceDependencyReference(
    null,
    keyName,
    null,
    localName,
    ResourceDependencyReferenceKind.Registry,
    registryKind,
    null,
    null,
    callback,
  );
}

function classDecorators(targetClass: ts.ClassLikeDeclarationBase): readonly ts.Decorator[] {
  return ts.canHaveDecorators(targetClass) ? ts.getDecorators(targetClass) ?? [] : [];
}

function readShadowDomAnnotation(
  context: ResourceRecognitionContext,
  call: ts.CallExpression | null,
): {
  readonly shadowOptions: ShadowOptionsDefinition | null;
  readonly sourceNode: ts.Node | null;
  readonly open: ConvergenceOpen | null;
} {
  if (call == null || call.arguments.length === 0) {
    return {
      shadowOptions: new ShadowOptionsDefinition(ShadowRootMode.Open),
      sourceNode: call,
      open: null,
    };
  }
  const argument = call.arguments[0] ?? null;
  if (argument == null) {
    return {
      shadowOptions: new ShadowOptionsDefinition(ShadowRootMode.Open),
      sourceNode: call,
      open: null,
    };
  }
  const read = context.expressionReader.evaluateExpression(argument);
  const value = read.value;
  if (value == null || value.kind === EvaluationValueKind.Unknown || value.kind === EvaluationValueKind.BoundaryValue) {
    return {
      shadowOptions: null,
      sourceNode: argument,
      open: new ConvergenceOpen(
        '@useShadowDOM(...) options did not close to a static shadow-root mode.',
        argument,
        convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceAnnotationOpen]),
      ),
    };
  }
  if (value.kind !== EvaluationValueKind.Object) {
    return {
      shadowOptions: new ShadowOptionsDefinition(ShadowRootMode.Open),
      sourceNode: argument,
      open: null,
    };
  }
  const modeRead = context.expressionReader.readObjectProperty(argument, 'mode');
  const mode = modeRead.value;
  const modeText = mode == null ? null : readStaticStringValue(mode);
  const pressure = convergenceOpenForReadPressure(
    '@useShadowDOM(...) options retained open evaluator pressure.',
    modeRead,
  )[0] ?? null;
  switch (modeText) {
    case 'open':
      return { shadowOptions: new ShadowOptionsDefinition(ShadowRootMode.Open), sourceNode: argument, open: pressure };
    case 'closed':
      return { shadowOptions: new ShadowOptionsDefinition(ShadowRootMode.Closed), sourceNode: argument, open: pressure };
    default:
      return {
        shadowOptions: null,
        sourceNode: argument,
        open: new ConvergenceOpen(
          '@useShadowDOM(...) options did not expose a static open/closed mode.',
          argument,
          convergenceReasonKindsForRead(modeRead, [OpenSeamReasonKind.ResourceAnnotationOpen]),
        ),
      };
  }
}

function readCaptureAnnotation(
  context: ResourceRecognitionContext,
  call: ts.CallExpression,
): {
  readonly capture: CustomElementCaptureDefinition | null;
  readonly callableTarget: StaticCallableTarget | null;
  readonly sourceNode: ts.Node | null;
  readonly open: ConvergenceOpen | null;
} {
  const argument = call.arguments[0] ?? null;
  if (argument == null) {
    return {
      capture: new CustomElementCaptureDefinition(CustomElementCaptureKind.All),
      callableTarget: null,
      sourceNode: call,
      open: null,
    };
  }
  const read = context.expressionReader.evaluateExpression(argument);
  const value = read.value;
  if (value?.kind === EvaluationValueKind.Function) {
    return {
      capture: new CustomElementCaptureDefinition(
        CustomElementCaptureKind.Predicate,
        targetReferenceForFunction(value, null) satisfies ResourceTargetReference,
      ),
      callableTarget: new StaticCallableTarget(
        value,
        context.evaluation.policy,
        context.evaluation.runtimeHost,
        read.openSeams,
      ),
      sourceNode: argument,
      open: convergenceOpenForReadPressure(
        '@capture(...) predicate retained open evaluator pressure.',
        read,
      )[0] ?? null,
    };
  }
  if (value == null || value.kind === EvaluationValueKind.Unknown || value.kind === EvaluationValueKind.BoundaryValue) {
    return {
      capture: new CustomElementCaptureDefinition(CustomElementCaptureKind.Open),
      callableTarget: null,
      sourceNode: argument,
      open: new ConvergenceOpen(
        '@capture(...) predicate did not close to a static function or non-function value.',
        argument,
        convergenceReasonKindsForRead(read, [OpenSeamReasonKind.ResourceAnnotationOpen]),
      ),
    };
  }
  return {
    capture: new CustomElementCaptureDefinition(CustomElementCaptureKind.All),
    callableTarget: null,
    sourceNode: argument,
    open: null,
  };
}
