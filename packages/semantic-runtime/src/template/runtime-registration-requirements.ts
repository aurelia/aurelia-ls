import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  registrationOperationsVisibleToContainer,
} from '../di/world-construction.js';
import {
  frameworkRegistrationKindForOperation,
  type ContainerRegistrationOperation,
} from '../di/container-registration.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { bindingBehaviorProjectsThroughValueConverter } from '../expression/binding-behavior-bind-effects.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { projectRuntimeExpressionAstValue } from '../expression/runtime-ast-value.js';
import { parseI18nTranslationKeyInterpolation } from '../i18n/key-evaluation-result.js';
import type { ProductHandle, IdentityHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import type { KernelStore } from '../kernel/store.js';
import type { CheckerTypeProjector } from '../type-system/checker-projector.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { RegistrationAdmissionProduct } from '../registration/registration-admission.js';
import {
  FrameworkRegistrationCapability,
  frameworkRegistrationCapabilitiesForKind,
} from '../registration/framework-registration-manifest.js';
import {
  BuiltInResourceExportVisibility,
  BuiltInResourcePackage,
  builtInResourceExportVisibility,
  builtInResourcePackageModuleSpecifier,
} from '../resources/built-in-resources.js';
import type { BuiltInResourceEmission } from '../resources/built-in-resource-catalog-materializer.js';
import type { BindingBehaviorDefinition } from '../resources/binding-behavior-definition.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { hasOpenWatchMetadata, WatchExpressionKind, WatchPropertyKeyKind } from '../resources/watch-definition.js';
import { checkerSymbolValueType, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import { checkerRawTypeAssignable } from '../type-system/checker-type-assignability.js';
import { CheckerStrictTrueComparisonKind } from '../type-system/checker-type-member-surface.js';
import { checkerTypeShapeHasUnresolvedBase } from '../type-system/checker-related-types.js';
import { checkerMemberForOwnerType, readCheckerTypeShape } from '../type-system/checker-type-shape-access.js';
import { CheckerTypeShapeKind } from '../type-system/type-shape.js';
import { VALUE_CONVERTER_WITH_CONTEXT_PROPERTY, valueConverterWithContextComparisonKindFromMembers } from '../type-system/value-converter-call-surface.js';
import { findVisibleTemplateResource, readVisibleTemplateResourceDefinition } from './compiler-resource-lookup.js';
import type { TemplateResourceScope } from './compiler-world.js';
import type { TemplateVisibleResource, TemplateVisibleResourceReference } from './compiler-world-reference.js';
import { runtimeAcceptedBindingExpressionAstForParse, runtimeAcceptedBindingExpressionAstForResult } from './expression-parse-projection.js';
import { expressionResourceOccurrences, isBindingBehaviorOccurrence } from './expression-resource-occurrence.js';
import type { RuntimeSpreadCompilationOrigin } from './runtime-spread-compilation.js';
import {
  TemplateCompilerFrameworkInstructionType,
  type TemplateCompilerRuntimeInstructionValue,
} from './template-instruction-runtime-value.js';
import {
  RuntimeRendererExportVisibility,
  RuntimeRendererGroup,
  RuntimeRendererPackage,
  runtimeRendererPackageModuleSpecifier,
} from './runtime-renderer.js';
import type { BuiltInRuntimeRendererEmission } from './runtime-renderer-catalog-materializer.js';
import {
  collectRuntimeRegistrationClosurePressure,
} from './runtime-registration-closure-pressure.js';
import { RuntimeSpreadCompilationHandoffState } from './runtime-spread-compilation-handoff.js';
import { RuntimeCompositionCompilerDemand } from './runtime-composition-compiler-demand.js';
import { TemplateCompilationCohortKind } from './template-compilation-cohort.js';
import type { TemplateCompilerWorldEmission } from './compiler-world-materializer.js';
import { sourceReference, type TemplateCompilerCompiledHandoffSpreadExpressionEntry } from './template-compiler-compiled-handoff-value.js';
import { nodeObserverDemandForFamily } from './runtime-node-observer-demand.js';
import type { TemplateCompilerContextFamilyValueRow } from './template-compiler-context-family-value.js';
import type { TemplateInstruction } from './instruction-ir.js';
import { expressionProductHandlesForInstruction, HydrateElementInstruction, TemplateInstructionKind } from './instruction-ir.js';
import {
  dedupeRuntimeRegistrationRequirementReasons as dedupeReasons,
  RuntimeRegistrationRequirementGroupKind,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
  runtimeRegistrationRequirementReason as reason,
  SemanticAppRuntimeRegistrationRequirements,
  type RuntimeNodeObserverTarget,
  type RuntimeRegistrationRequirementCompilerInput,
  type RuntimeRegistrationRequirementGroupReference,
  type RuntimeRegistrationRequirementLeaf,
  type RuntimeRegistrationRequirementReason,
  type RuntimeRegistrationRequirementSelection,
} from './runtime-registration-requirement-model.js';

export {
  SEMANTIC_APP_RUNTIME_REGISTRATION_REQUIREMENTS_VERSION,
  RuntimeRegistrationRequirementGroupKind,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
  SemanticAppRuntimeRegistrationRequirements,
  type RuntimeRegistrationRequirementCompilerInput,
  type RuntimeRegistrationRequirementGroupReference,
  type RuntimeRegistrationRequirementLeaf,
  type RuntimeRegistrationRequirementReason,
  type RuntimeRegistrationRequirementSelection,
} from './runtime-registration-requirement-model.js';

interface RequirementUse {
  readonly compilerWorldProductHandle: ProductHandle;
  readonly catalogProductHandle: ProductHandle;
  readonly targetProductHandle: ProductHandle;
  readonly staticUseCount: number;
}

interface ProviderIdentity {
  readonly productHandle: ProductHandle;
  readonly identityHandle: IdentityHandle;
}

interface RuntimeRendererUse {
  readonly compilerWorldProductHandle: ProductHandle;
  readonly targetName: string;
  readonly staticUseCount: number;
}

const runtimeHtmlDefaultResourcesGroup: RuntimeRegistrationRequirementGroupReference = {
  moduleSpecifier: '@aurelia/runtime-html',
  exportName: 'DefaultResources',
};

const runtimeHtmlDefaultRenderersGroup: RuntimeRegistrationRequirementGroupReference = {
  moduleSpecifier: '@aurelia/runtime-html',
  exportName: 'DefaultRenderers',
};

const eventModifierConservativeGroup: RuntimeRegistrationRequirementGroupReference = {
  moduleSpecifier: '@aurelia/runtime-html',
  exportName: 'EventModifierRegistration',
};

/**
 * Project the runtime-html registration subset for one complete AOT app cohort.
 *
 * The browser handoff owns currentness validation around this projection. All registration lookups here must use
 * the same emission as the compiler inputs and instructions in that handoff.
 */
export function projectSemanticAppRuntimeRegistrationRequirements(
  appEmission: AureliaAppWorldProjectEmission,
  compilerInputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  store: KernelStore,
  cohortReasons: readonly RuntimeRegistrationRequirementReason[] = [],
) {
  const resourceReasons: RuntimeRegistrationRequirementReason[] = [];
  const rendererReasons: RuntimeRegistrationRequirementReason[] = [];
  const eventReasons: RuntimeRegistrationRequirementReason[] = [];
  const unavailableReasons = [
    ...cohortReasons,
    ...compilerInputs.flatMap((input) => input.unavailableReasons),
    ...compilerInputs.flatMap((input) =>
      input.family != null
      && input.instructions != null
      && input.family.isCurrent()
      && input.instructions.isCurrent()
        ? []
        : input.unavailableReasons.length > 0
          ? []
          : [reason(
              RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
              'Runtime registration projection requires current browser-final compiler products.',
              [input.resource.compilation.localKey],
            )]
    ),
  ];
  resourceReasons.push(...unavailableReasons);
  rendererReasons.push(...unavailableReasons);
  eventReasons.push(...unavailableReasons);

  const closurePressure = collectRuntimeRegistrationClosurePressure(appEmission, compilerInputs);
  resourceReasons.push(...closurePressure.resources);
  rendererReasons.push(...closurePressure.renderers);
  eventReasons.push(...closurePressure.eventModifier);

  const { resourceUses, watcherExpressions } = collectRuntimeHtmlResourceUses(
    appEmission, compilerInputs, store, resourceReasons, rendererReasons, eventReasons,
  );
  const observerReasons = [...closurePressure.nodeObserverLocator];
  const targets: RuntimeNodeObserverTarget[] = [];
  const rendererProjection = collectRendererUses(
    compilerInputs, rendererReasons, store, appEmission.templates.expressionWorld.projector, targets, observerReasons,
  );
  const providerAttribution = new ProviderAttributionIndex(appEmission, compilerInputs);
  const resourceSelection = resourceReasons.length === 0
    ? exactResourceSelection(appEmission, providerAttribution, resourceUses, resourceReasons)
    : null;
  const rendererSelection = rendererReasons.length === 0
    ? exactRendererSelection(appEmission, providerAttribution, rendererProjection.uses, rendererReasons)
    : null;
  const eventSelection = eventReasons.length === 0
    ? exactEventModifierSelection(providerAttribution, compilerInputs, rendererProjection.eventModifierUseCount, eventReasons)
    : null;

  const worlds = compilerInputs.map(input => input.resource.compilation.compilerWorld.world.productHandle);
  if (!worlds.length) {
    observerReasons.push(reason(RuntimeRegistrationRequirementReasonKind.CompilerCohortIncomplete,
      'There is no compiled cohort for native observation demand.', []));
  } else if (providerAttribution.uniqueCapabilityProviders(
    worlds, FrameworkRegistrationCapability.RuntimeHtmlCompilerServices, 'rendering',
  ).length !== 1) {
    observerReasons.push(reason(RuntimeRegistrationRequirementReasonKind.ProviderAttributionAmbiguous,
      'Rendering does not have one root provider of the standard observation services.', worlds));
  }
  // updateTrigger checks the concrete service before checking the binding or its mode. Its selection
  // matters even when the binding is not a property binding and no native target was reached.
  for (const leaf of resourceSelection?.leaves ?? []) {
    if (leaf.exportName === 'UpdateTriggerBindingBehavior') {
      observerReasons.push(reason(RuntimeRegistrationRequirementReasonKind.NodeObserverDemandOpen,
        'UpdateTriggerBindingBehavior requires the concrete NodeObserverLocator.',
        [leaf.moduleSpecifier, leaf.exportName, leaf.providerAdmissionProductHandle ?? '(unknown)']));
    }
  }
  observerReasons.push(...resourceReasons, ...rendererReasons);
  const requirements = new SemanticAppRuntimeRegistrationRequirements(
    resourceSelection ?? conservativeSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultResources,
      runtimeHtmlDefaultResourcesGroup,
      resourceReasons,
    ),
    rendererSelection ?? conservativeSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultRenderers,
      runtimeHtmlDefaultRenderersGroup,
      rendererReasons,
    ),
    eventSelection ?? conservativeSelection(
      RuntimeRegistrationRequirementGroupKind.EventModifierRegistration,
      eventModifierConservativeGroup,
      eventReasons,
    ),
    {
      state: observerReasons.length ? 'open' : targets.length ? 'required' : 'no-static-demand',
      targets,
      reasons: dedupeReasons(observerReasons),
    },
  );
  return { requirements, watcherExpressions };
}

function collectRuntimeHtmlResourceUses(
  appEmission: AureliaAppWorldProjectEmission,
  inputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  store: KernelStore,
  resourceReasons: RuntimeRegistrationRequirementReason[],
  rendererReasons: RuntimeRegistrationRequirementReason[],
  eventReasons: RuntimeRegistrationRequirementReason[],
) {
  const configured = appEmission.appWorld.configuredResources.catalogEmission.resources;
  const byDefinition = new Map(configured.flatMap((emission) => emission.definition?.productHandle == null
    ? []
    : [[emission.definition.productHandle, emission] as const]
  ));
  const byResource = new Map(configured.flatMap((emission) => emission.resource.productHandle == null
    ? []
    : [[emission.resource.productHandle, emission] as const]
  ));
  const uses = new Map<string, RequirementUse>();
  const expressionDemand: ExpressionResourceDemand = {
    store: appEmission.templates.expressionWorld.projector.publication, byResource, uses, reasons: resourceReasons,
  };
  const watchers = controllerWatchDemand(store, expressionDemand);
  // A root or a route can own a controller even without a compiled template.
  for (const { definition, cohorts } of appEmission.templates.cohortPlan.ownerPlans) {
    for (const cohort of cohorts) {
      if (cohort.kind === TemplateCompilationCohortKind.App) {
        watchers.visit(definition.productHandle, cohort.parentCompilerWorld);
      }
    }
  }
  const compositionDemand = new RuntimeCompositionCompilerDemand(appEmission.templates.resources, inputs);
  for (const input of inputs) {
    const family = input.family;
    if (family == null) continue;
    const compilerWorldProductHandle = input.resource.compilation.compilerWorld.world.productHandle;
    const spreadPressure = runtimeSpreadRegistrationPressure(input);
    if (spreadPressure != null) {
      resourceReasons.push(spreadPressure);
      rendererReasons.push(spreadPressure);
      eventReasons.push(spreadPressure);
    }
    const dynamicInstructions = input.spreadHandoff?.state === RuntimeSpreadCompilationHandoffState.Exact
      ? input.spreadHandoff.instructionClosures.flatMap((closure) =>
          closure.instructions.map((entry) => entry.instruction)
        )
      : [];
    const spreads = input.resource.runtimeAnalysis.runtimeComposition.spreads;
    const compositionOwners = new Map<ProductHandle, CompositionSpreadOrigin>();
    for (const { origin, createdInstructionProductHandles } of spreads.compilations) {
      if (origin.kind === 'template') continue;
      for (const handle of createdInstructionProductHandles) compositionOwners.set(handle, origin);
    }
    const parses = new Map(spreads.expressionParses.map((parse) => [parse.productHandle, parse]));
    const runtimeRendering = input.resource.runtimeAnalysis.runtimeRendering;
    for (const controller of input.resource.runtimeAnalysis.runtimeComposition.composedControllers) {
      watchers.visit(controller.definitionProductHandle, input.resource.compilation.compilerWorld);
    }
    const planned = input.resource.runtimeAnalysis.expressionResourcePlan.entries;
    const unplannedTransfers = new Map(runtimeRendering.dynamicExpressionParses.map(parse => [parse.productHandle, parse]));
    for (const entry of planned) unplannedTransfers.delete(entry.expressionProductHandle);
    const plannedResources = new Set(planned.flatMap(entry => entry.builtInResource?.productHandle == null
      ? [] : [entry.builtInResource.productHandle]));
    const liveExpressions = new Set<ProductHandle>();
    for (const instruction of [...family.instructions, ...dynamicInstructions]) {
      const owner = compositionOwners.get(instruction.productHandle);
      const world = owner?.compilerWorldProductHandle ?? compilerWorldProductHandle;
      if (instruction.instructionKind === TemplateInstructionKind.TranslationBinding) {
        // The plugin reparses a CustomExpression as interpolation. Unlike t.bind, this raw key has no
        // expression product in the rendered plan. A normal spread uses the receiving render context.
        const key = parseI18nTranslationKeyInterpolation(instruction.rawExpression);
        if (key.kind !== ExpressionParseResultKind.InterpolationAbsent) {
          const ast = runtimeAcceptedBindingExpressionAstForResult(key);
          const scopes = owner == null
            ? runtimeRendering.readBindingsForInstruction(instruction.productHandle)
              .map(binding => runtimeRendering.requireRenderContextForBinding(binding.productHandle).resourceScope)
            : [owner.resourceScope];
          if (scopes.length === 0) scopes.push(input.resource.compilation.compilerWorld.resourceScope);
          for (const scope of scopes) {
            collectUnplannedExpressionUses(ast, instruction.productHandle, world, scope, expressionDemand);
          }
        }
      } else if (owner != null) {
        for (const handle of expressionProductHandlesForInstruction(instruction)) {
          const parse = parses.get(handle);
          const ast = parse == null ? null : runtimeAcceptedBindingExpressionAstForParse(parse);
          collectUnplannedExpressionUses(ast, handle, world, owner.resourceScope, expressionDemand);
        }
      } else if (family.liveExpressions.length > 0 || unplannedTransfers.size > 0) {
        // A hook can create or replace a binding *after* the authored expression plan. Only spend live
        // parser products actually referenced by final instructions (a parse may serve multiple text holes).
        for (const handle of expressionProductHandlesForInstruction(instruction)) {
          const transfer = unplannedTransfers.get(handle);
          if (transfer != null) {
            // Never substitute the declaring scope for a forwarded expression whose locator is unknown.
            const ast = runtimeAcceptedBindingExpressionAstForParse(transfer);
            const bindings = runtimeRendering.readBindingsForInstruction(instruction.productHandle);
            if (bindings.length === 0) collectUnplannedExpressionUses(ast, handle, world, null, expressionDemand);
            for (const binding of bindings) {
              const scope = runtimeRendering.readRenderContextForBinding(binding.productHandle)?.resourceScope ?? null;
              collectUnplannedExpressionUses(ast, handle, world, scope, expressionDemand);
            }
            continue;
          }
          const live = family.liveExpressionForProduct(handle);
          if (live == null || liveExpressions.has(handle)) continue;
          liveExpressions.add(handle);
          const scope = input.resource.compilation.compilerWorld.resourceScope;
          collectUnplannedExpressionUses(runtimeAcceptedBindingExpressionAstForResult(live.result), handle, world,
            live.compilerScopeIdentityHandle === scope.identityHandle ? scope : null, expressionDemand, plannedResources);
        }
      }
      const reference = instructionResourceReference(instruction);
      if (reference == null) continue;
      watchers.visit(reference.definitionProductHandle, input.resource.compilation.compilerWorld);
      const emission = builtInEmissionForReference(reference, byDefinition, byResource);
      if (emission == null) {
        if (reference.definitionProductHandle == null || reference.resourceProductHandle == null) {
          resourceReasons.push(reason(
            RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
            'A browser-final instruction selected a resource without a complete product and definition identity.',
            [instruction.productHandle, world],
          ));
        }
        continue;
      }
      if (emission.resource.packageId !== BuiltInResourcePackage.RuntimeHtml) continue;
      addRequirementUse(uses, world, emission, 1);
      if (emission.resource.targetName === 'AuCompose' && instruction instanceof HydrateElementInstruction) {
        const compileReason = compositionDemand.reasonFor(input, instruction);
        if (compileReason != null) {
          resourceReasons.push(compileReason);
          rendererReasons.push(compileReason);
          eventReasons.push(compileReason);
        }
      }
    }

    for (const entry of planned) {
      if (entry.resource == null) {
        resourceReasons.push(reason(
          RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
          'A runtime expression resource occurrence has no selected compiler resource.',
          [entry.expressionProductHandle, compilerWorldProductHandle],
        ));
        continue;
      }
      // Ordinary ...$attrs transfers already have rendered bindings. Their selected resources have
      // the same ability to request additional leaves as an unrendered composition-host capture.
      if (entry.builtInResource == null) {
        const expression = entry.resourceKind === ResourceDefinitionKind.BindingBehavior
          ? entry.occurrence.expression : entry.expression;
        collectCustomResourcePressure(expressionDemand, entry.resource, entry.resourceKind, expression.name.name,
          entry.expressionProductHandle, compilerWorldProductHandle);
        continue;
      }
      const emission = entry.builtInResource.productHandle == null ? null : byResource.get(entry.builtInResource.productHandle);
      if (emission == null || emission.resource.packageId !== BuiltInResourcePackage.RuntimeHtml) continue;
      addRequirementUse(uses, compilerWorldProductHandle, emission, 1);
    }

    const instructionLaneSeams = runtimeRendering.openSeams.filter((seam) => seam.reasonKinds.some((kind) =>
      kind === OpenSeamReasonKind.RuntimeRenderingProductMissing
      || kind === OpenSeamReasonKind.RuntimeRenderingRendererUnavailable
      || kind === OpenSeamReasonKind.SpreadHydrationContextOpen
    ));
    if (instructionLaneSeams.length > 0) {
      const laneReason = reason(
        RuntimeRegistrationRequirementReasonKind.RuntimeInstructionLaneOpen,
        'Runtime rendering retained an open instruction or spread-compilation lane.',
        instructionLaneSeams.map((seam) => seam.handle),
      );
      resourceReasons.push(laneReason);
      rendererReasons.push(laneReason);
      eventReasons.push(laneReason);
    }
  }
  return { resourceUses: [...uses.values()], watcherExpressions: watchers.entries };
}

/** A controller's watch metadata is separate from its template instructions.
 * The controller only asks IExpressionParser for strings, not functions or numeric/symbol keys. */
function controllerWatchDemand(store: KernelStore, demand: ExpressionResourceDemand) {
  const entries: TemplateCompilerCompiledHandoffSpreadExpressionEntry[] = [];
  const seen = new Map<ProductHandle, Set<ProductHandle>>();
  function visit(handle: ProductHandle | null, compiler: TemplateCompilerWorldEmission) {
    if (handle == null) return;
    const world = compiler.world.productHandle;
    let definitions = seen.get(world);
    if (!definitions) seen.set(world, definitions = new Set());
    if (definitions.has(handle)) return;
    definitions.add(handle);
    const definition = store.readProductDetail(ResourceProductDetails.Definition, handle);
    if (definition?.type !== ResourceDefinitionKind.CustomElement && definition?.type !== ResourceDefinitionKind.CustomAttribute) return;
    const site = sourceReference(store, definition.sourceAddressHandle)?.label ?? definition.name;
    const refuse = (detail: string) => demand.reasons.push(reason(
      RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
      `Cannot precompile controller watch for '${definition.name}' at ${site}: ${detail}`,
      [world, handle, detail],
    ));
    if (hasOpenWatchMetadata(store, definition)) refuse('watch metadata is unresolved.');
    for (const { expression } of definition.watches) {
      if (expression.kind === WatchExpressionKind.DependencyCollectionFunction) continue;
      const key = expression.propertyKey;
      if (key?.kind === WatchPropertyKeyKind.Number || key?.kind === WatchPropertyKeyKind.Symbol) continue;
      if (key?.kind !== WatchPropertyKeyKind.String || key.text == null) {
        refuse('watch expression is unknown.');
        continue;
      }
      const source = key.text;
      const result = compiler.expressionParser.parse(source, 'IsProperty');
      const ast = runtimeAcceptedBindingExpressionAstForResult(result);
      const value = ast && projectRuntimeExpressionAstValue(ast, compiler.compilerTarget).value;
      if (!ast || !value) {
        refuse(`no exact IsProperty projection for ${JSON.stringify(source)}.`);
        continue;
      }
      entries.push({ source, expressionType: 'IsProperty', value });
      // The controller locator need not be the template's lexical scope.
      collectUnplannedExpressionUses(ast, handle, world, null, demand);
    }
  }
  return { visit, entries };
}

type CompositionSpreadOrigin = Exclude<RuntimeSpreadCompilationOrigin, { kind: 'template' }>;

interface ExpressionResourceDemand {
  readonly store: ProductDetailReadView;
  readonly byResource: ReadonlyMap<ProductHandle, BuiltInResourceEmission>;
  readonly uses: Map<string, RequirementUse>;
  readonly reasons: RuntimeRegistrationRequirementReason[];
}

const behaviorModules = new Set(['aurelia', '@aurelia/runtime-html']);

/** A selected, directly decorated class whose only member is an empty bind cannot request another resource. */
function hasOnlyEmptyBind(store: ProductDetailReadView, definition: BindingBehaviorDefinition): boolean {
  const shape = readCheckerTypeShape(store, definition.target.targetType);
  if (shape?.shapeKind !== CheckerTypeShapeKind.Class || shape.carrier?.declarations.length !== 1) return false;
  const declaration = shape.carrier.declarations[0]!;
  if (!ts.isClassDeclaration(declaration) || declaration.getSourceFile().isDeclarationFile
    || declaration.name?.text !== definition.target.localName || declaration.heritageClauses?.length
    || declaration.members.length !== 1) return false;
  const decorators = ts.getDecorators(declaration);
  const decorator = decorators?.length === 1 ? decorators[0]!.expression : null;
  if (decorator == null || !ts.isCallExpression(decorator)
    || checkerValueImportName(decorator.expression, shape.carrier.checker, behaviorModules) !== 'bindingBehavior') return false;
  const bind = declaration.members[0]!;
  return ts.isMethodDeclaration(bind) && ts.isIdentifier(bind.name) && bind.name.text === 'bind'
    && !bind.modifiers?.length && bind.asteriskToken == null && bind.body?.statements.length === 0
    && bind.parameters.every(parameter => ts.isIdentifier(parameter.name)
      && parameter.initializer == null && !parameter.modifiers?.length)
    && checkerMemberForOwnerType(shape, 'unbind') == null;
}

/** Custom resources may request further behavior/converter lookups through the binding, including on unbind. */
function collectCustomResourcePressure(
  demand: ExpressionResourceDemand,
  selected: TemplateVisibleResource | null,
  kind: ResourceDefinitionKind,
  name: string,
  handle: ProductHandle,
  world: ProductHandle,
): void {
  const definition = readVisibleTemplateResourceDefinition(demand.store, selected);
  let summary: string;
  if (definition == null || definition.type !== kind) {
    summary = `No complete ${kind} definition was selected for '${name}' in the invocation scope.`;
  } else if (definition.type === ResourceDefinitionKind.ValueConverter) {
    // evaluatorUseConverter passes the binding only for withContext === true. Read the committed checker
    // surface without publishing new products during detachment. A deferred member is not a proven absence.
    const shape = readCheckerTypeShape(demand.store, definition.target.targetType);
    if (shape != null && shape.shapeKind !== CheckerTypeShapeKind.Any && shape.shapeKind !== CheckerTypeShapeKind.Unknown) {
      const context = valueConverterWithContextComparisonKindFromMembers(demand.store, shape.members);
      if (context === CheckerStrictTrueComparisonKind.DefinitelyFalse) return;
      if (context === CheckerStrictTrueComparisonKind.Missing && (shape.carrier != null || shape.members.length > 0)
        && !checkerTypeShapeHasUnresolvedBase(shape)) {
        const member = checkerMemberForOwnerType(shape, VALUE_CONVERTER_WITH_CONTEXT_PROPERTY);
        if (member == null) return;
        const { checker, symbol } = member;
        const type = checkerSymbolValueType(checker, symbol);
        if (type != null && checkerRawTypeAssignable(checker, type, checker.getFalseType())
          && !checkerRawTypeAssignable(checker, checker.getTrueType(), type)) return;
      }
    }
    summary = `Value converter '${name}' may receive the binding through withContext and request other resources.`;
  } else {
    if (definition.type === ResourceDefinitionKind.BindingBehavior && hasOnlyEmptyBind(demand.store, definition)) return;
    summary = `Custom binding behavior '${name}' may request other resources during bind or unbind.`;
  }
  demand.reasons.push(reason(RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen, summary,
    [handle, world, kind, name]));
}

/**
 * Browser-final changes, compiler-only composition captures and raw i18n keys may have no rendered plan. Keep the union of
 * every wrapper in every hole (including evaluate-only and teardown demand) without guessing which bind succeeds.
 */
function collectUnplannedExpressionUses(
  ast: ExpressionAstNode | null,
  handle: ProductHandle,
  world: ProductHandle,
  scope: TemplateResourceScope | null,
  demand: ExpressionResourceDemand,
  plannedResources?: ReadonlySet<ProductHandle>,
): void {
  const { byResource, uses, reasons } = demand;
  if (ast == null) {
    reasons.push(reason(RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
      'An instruction has no accepted expression for resource lookup.', [handle, world]));
    return;
  }
  const retain = (kind: ResourceDefinitionKind, name: string): BuiltInResourceEmission | null => {
    const selected = findVisibleTemplateResource(scope, kind, name);
    const emission = selected?.resourceProductHandle == null ? null : byResource.get(selected.resourceProductHandle) ?? null;
    if (emission == null) {
      collectCustomResourcePressure(demand, selected, kind, name, handle, world);
    } else if (emission.resource.packageId === BuiltInResourcePackage.RuntimeHtml
      && emission.resource.productHandle != null && !plannedResources?.has(emission.resource.productHandle)) {
      // Regeneration also visits unchanged expressions. Don't count an already planned leaf twice,
      // but still follow any converter projection required by the final behavior chain.
      addRequirementUse(uses, world, emission, 1);
    }
    return emission;
  };
  for (const occurrence of expressionResourceOccurrences(ast)) {
    const selected = retain(occurrence.resourceKind, occurrence.expression.name.name);
    if (selected?.resource.resourceKind === ResourceDefinitionKind.BindingBehavior && isBindingBehaviorOccurrence(occurrence)
      && bindingBehaviorProjectsThroughValueConverter(occurrence.expression, selected.resource.name)) {
      retain(ResourceDefinitionKind.ValueConverter, selected.resource.name);
    }
  }
}

function runtimeSpreadRegistrationPressure(
  input: RuntimeRegistrationRequirementCompilerInput,
): RuntimeRegistrationRequirementReason | null {
  const handoff = input.spreadHandoff;
  if (handoff?.state === RuntimeSpreadCompilationHandoffState.Exact) return null;
  const compilerWorldProductHandle = input.resource.compilation.compilerWorld.world.productHandle;
  if (handoff == null) {
    return reason(
      RuntimeRegistrationRequirementReasonKind.RuntimeSpreadCompilationRequired,
      'Runtime registration projection has no paired runtime spread compilation handoff.',
      [compilerWorldProductHandle, 'spread-handoff-unavailable'],
    );
  }
  return reason(
    RuntimeRegistrationRequirementReasonKind.RuntimeSpreadCompilationRequired,
    `Runtime spread compilation handoff is ${handoff.state}: ${handoff.reasons
      .map((entry) => entry.summary)
      .join(' ')}`,
    [
      compilerWorldProductHandle,
      handoff.state,
      ...handoff.reasons.flatMap((entry) => [entry.reasonKind, ...entry.stableKeys]),
    ],
  );
}

function collectRendererUses(
  inputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  rendererReasons: RuntimeRegistrationRequirementReason[],
  store: KernelStore,
  projector: CheckerTypeProjector,
  targets: RuntimeNodeObserverTarget[],
  observerReasons: RuntimeRegistrationRequirementReason[],
): { readonly uses: readonly RuntimeRendererUse[]; readonly eventModifierUseCount: number } {
  const uses = new Map<string, RuntimeRendererUse>();
  let eventModifierUseCount = 0;
  for (const input of inputs) {
    const family = input.family;
    const instructions = input.instructions;
    if (family == null || instructions == null) continue;
    const compilerWorld = input.resource.compilation.compilerWorld;
    const exactSpreadClosures = input.spreadHandoff?.state === RuntimeSpreadCompilationHandoffState.Exact
      ? input.spreadHandoff.instructionClosures
      : [];
    const instructionByValue = new Map([
      ...instructions.instructions.map((entry) => [entry.value, entry.instruction] as const),
      ...exactSpreadClosures.flatMap((closure) => closure.instructions.map((entry) =>
        [entry.value, entry.instruction] as const
      )),
    ]);
    // RuntimeRendering claims belong to the authored compiler family and predate browser-final regeneration. They
    // cross-check renderer-product participation; the browser-final numeric ABI plus effective ordered catalog remains
    // the dispatch authority, so instruction-product identity is deliberately not joined across those two families.
    const claimedRendererProducts = new Set(input.resource.runtimeAnalysis.runtimeRendering.records.flatMap((record) =>
      record.kind === 'semantic-claim'
      && record.predicateKey === KernelVocabulary.Binding.InstructionUsesRuntimeRenderer.key
        ? [record.objectHandle as ProductHandle]
        : []
    ));
    // These invocations have been compiled but have not been rendered; they have no InstructionUsesRuntimeRenderer claim.
    const compilerOnlyCompositionInstructions = new Set(
      input.resource.runtimeAnalysis.runtimeComposition.spreads.instructions.map((instruction) => instruction.productHandle),
    );
    const observe = nodeObserverDemandForFamily(store, projector, input, targets, observerReasons);
    const visit = (value: TemplateCompilerRuntimeInstructionValue, receiver: TemplateCompilerContextFamilyValueRow | 'controller' | null): void => {
      const instruction = instructionByValue.get(value) ?? null;
      if (instruction == null) {
        rendererReasons.push(reason(
          RuntimeRegistrationRequirementReasonKind.RuntimeRendererClaimMismatch,
          'A browser-final runtime wire has no paired semantic instruction identity.',
          [compilerWorld.world.productHandle, String(value.type)],
        ));
        return;
      }
      observe(instruction, value, receiver);
      // SpreadBinding consumes the type-51 wrapper itself and dispatches only its inner instruction through IRenderer.
      if (value.type === TemplateCompilerFrameworkInstructionType.SpreadElementProp) {
        visit(value.instruction, null);
        return;
      }
      if (value.type === TemplateCompilerFrameworkInstructionType.ListenerBinding && value.modifier != null) {
        eventModifierUseCount += 1;
      }
      const candidates = compilerWorld.runtimeRenderers.filter((emission) =>
        emission.renderer.targetInstructionType === value.type
      );
      if (candidates.length !== 1) {
        rendererReasons.push(reason(
          RuntimeRegistrationRequirementReasonKind.RuntimeInstructionAbiUnmodeled,
          `Runtime instruction ABI type '${value.type}' does not select one exact configured renderer catalog target.`,
          [
            instruction.productHandle,
            compilerWorld.world.productHandle,
            String(value.type),
            ...candidates.map((candidate) => candidate.renderer.productHandle ?? candidate.renderer.targetName),
          ],
        ));
      } else {
        const candidate = candidates[0]!;
        const claimed = compilerWorld.rendering.rendererForInstruction(instruction);
        if (
          claimed == null
          || claimed.productHandle !== candidate.renderer.productHandle
          || candidate.renderer.productHandle == null
          || (!compilerOnlyCompositionInstructions.has(instruction.productHandle)
            && !claimedRendererProducts.has(candidate.renderer.productHandle))
        ) {
          rendererReasons.push(reason(
            RuntimeRegistrationRequirementReasonKind.RuntimeRendererClaimMismatch,
            `Runtime instruction ABI type '${value.type}', the active Rendering service, and runtime renderer claims do not select the same catalog product.`,
            [
              instruction.productHandle,
              candidate.renderer.productHandle ?? candidate.renderer.targetName,
              claimed?.productHandle ?? '(none)',
            ],
          ));
        }
        const targetName = candidate.renderer.targetName;
        const key = `${compilerWorld.world.productHandle}:${targetName}`;
        const existing = uses.get(key);
        uses.set(key, {
          compilerWorldProductHandle: compilerWorld.world.productHandle,
          targetName,
          staticUseCount: (existing?.staticUseCount ?? 0) + 1,
        });
      }
      nestedRuntimeInstructionValues(value).forEach(prop => visit(prop, 'controller'));
    };
    for (const context of instructions.contexts) {
      context.rows.forEach((row, index) => row.forEach(value => visit(value, context.context.rows[index]!)));
      context.surrogates.forEach(value => visit(value, null));
    }
    exactSpreadClosures.forEach((closure) => closure.roots.forEach(value => visit(value, null)));
  }
  return { uses: [...uses.values()], eventModifierUseCount };
}

function nestedRuntimeInstructionValues(
  value: TemplateCompilerRuntimeInstructionValue,
): readonly TemplateCompilerRuntimeInstructionValue[] {
  switch (value.type) {
    case TemplateCompilerFrameworkInstructionType.HydrateElement:
    case TemplateCompilerFrameworkInstructionType.HydrateAttribute:
    case TemplateCompilerFrameworkInstructionType.HydrateTemplateController:
      return value.props;
    default:
      return [];
  }
}

function exactResourceSelection(
  appEmission: AureliaAppWorldProjectEmission,
  providerAttribution: ProviderAttributionIndex,
  uses: readonly RequirementUse[],
  reasons: RuntimeRegistrationRequirementReason[],
): RuntimeRegistrationRequirementSelection | null {
  const configured = appEmission.appWorld.configuredResources.catalogEmission;
  const resourcesByProduct = new Map(configured.resources.flatMap((emission) =>
    emission.resource.productHandle == null ? [] : [[emission.resource.productHandle, emission] as const]
  ));
  const counts = aggregateUses(uses);
  const leaves: RuntimeRegistrationRequirementLeaf[] = [];
  for (const [productHandle, use] of counts) {
    const emission = resourcesByProduct.get(productHandle) ?? null;
    if (emission == null) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
        'A selected runtime-html resource is absent from its configured catalog.',
        [productHandle],
      ));
      continue;
    }
    if (builtInResourceExportVisibility(emission.resource) !== BuiltInResourceExportVisibility.Public) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.PackageExportUnavailable,
        `Selected resource '${emission.resource.targetName}' is not exported from its public package entrypoint.`,
        [productHandle, emission.resource.targetName],
      ));
      continue;
    }
    const provider = providerAttribution.uniqueProvider(
      use.worlds,
      use.catalogProductHandle,
      appEmission.appWorld.configuredResources.selections,
    );
    if (provider == null) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.ProviderAttributionAmbiguous,
        `Selected resource '${emission.resource.targetName}' does not have one exact visible catalog provider.`,
        [productHandle, use.catalogProductHandle, ...use.worlds],
      ));
      continue;
    }
    const catalog = configured.catalogs.find((candidate) => candidate.productHandle === use.catalogProductHandle) ?? null;
    const ordinal = catalog?.resources.findIndex((candidate) => candidate.productHandle === productHandle) ?? -1;
    if (ordinal < 0) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
        `Selected resource '${emission.resource.targetName}' lost catalog order authority.`,
        [productHandle, use.catalogProductHandle],
      ));
      continue;
    }
    leaves.push({
      moduleSpecifier: builtInResourcePackageModuleSpecifier(emission.resource.packageId),
      exportName: emission.resource.targetName,
      productHandle: emission.resource.productHandle,
      identityHandle: emission.resource.identityHandle,
      definitionProductHandle: emission.definition?.productHandle ?? null,
      definitionIdentityHandle: emission.definition?.identityHandle ?? null,
      catalogProductHandle: emission.catalogProductHandle,
      providerAdmissionProductHandle: provider.productHandle,
      providerAdmissionIdentityHandle: provider.identityHandle,
      ordinal,
      staticUseCount: use.staticUseCount,
    });
  }
  return reasons.length === 0
    ? exactSelection(
        RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultResources,
        runtimeHtmlDefaultResourcesGroup,
        leaves.sort((left, right) => left.ordinal - right.ordinal),
      )
    : null;
}

function exactRendererSelection(
  appEmission: AureliaAppWorldProjectEmission,
  providerAttribution: ProviderAttributionIndex,
  uses: readonly RuntimeRendererUse[],
  reasons: RuntimeRegistrationRequirementReason[],
): RuntimeRegistrationRequirementSelection | null {
  const configured = appEmission.appWorld.configuredRenderers.catalogEmission;
  const runtimeHtmlCatalog = configured.catalogs.find((catalog) =>
    catalog.packageId === RuntimeRendererPackage.RuntimeHtml
    && catalog.group === RuntimeRendererGroup.RuntimeHtmlDefaultRenderers
  ) ?? null;
  const runtimeHtmlEmissions = configured.renderers.filter((emission) =>
    emission.renderer.packageId === RuntimeRendererPackage.RuntimeHtml
    && emission.renderer.group === RuntimeRendererGroup.RuntimeHtmlDefaultRenderers
  );
  const useCounts = new Map<string, { count: number; worlds: Set<ProductHandle> }>();
  for (const use of uses) {
    const existing = useCounts.get(use.targetName) ?? { count: 0, worlds: new Set<ProductHandle>() };
    existing.count += use.staticUseCount;
    existing.worlds.add(use.compilerWorldProductHandle);
    useCounts.set(use.targetName, existing);
  }
  const leaves: RuntimeRegistrationRequirementLeaf[] = [];
  for (const [targetName, use] of useCounts) {
    const emission = runtimeHtmlEmissions.find((candidate) => candidate.renderer.targetName === targetName) ?? null;
    if (emission == null || runtimeHtmlCatalog == null) {
      // Plugin renderers are preserved by their plugin configuration and do not become runtime-html leaves.
      const pluginRenderer = configured.renderers.find((candidate) => candidate.renderer.targetName === targetName) ?? null;
      if (pluginRenderer == null) {
        reasons.push(reason(
          RuntimeRegistrationRequirementReasonKind.RuntimeRendererUnavailable,
          `Renderer target '${targetName}' is not present in an admitted renderer catalog.`,
          [targetName, ...use.worlds],
        ));
      }
      continue;
    }
    if (emission.renderer.exportVisibility !== RuntimeRendererExportVisibility.Public) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.PackageExportUnavailable,
        `Selected renderer '${targetName}' is not exported from its public package entrypoint.`,
        [emission.renderer.productHandle ?? targetName, targetName],
      ));
      continue;
    }
    const provider = providerAttribution.uniqueProvider(
      [...use.worlds],
      runtimeHtmlCatalog.productHandle,
      appEmission.appWorld.configuredRenderers.selections,
      'rendering',
    );
    if (provider == null) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.ProviderAttributionAmbiguous,
        `Selected renderer '${targetName}' does not have one exact visible catalog provider.`,
        [emission.renderer.productHandle ?? targetName, runtimeHtmlCatalog.productHandle, ...use.worlds],
      ));
      continue;
    }
    const ordinal = runtimeHtmlCatalog.renderers.findIndex((candidate) =>
      candidate.productHandle === emission.renderer.productHandle
    );
    if (ordinal < 0) {
      reasons.push(reason(
        RuntimeRegistrationRequirementReasonKind.RuntimeRendererUnavailable,
        `Selected renderer '${targetName}' lost catalog order authority.`,
        [emission.renderer.productHandle ?? targetName],
      ));
      continue;
    }
    leaves.push(rendererLeaf(emission, provider, runtimeHtmlCatalog.productHandle, ordinal, use.count));
  }
  return reasons.length === 0
    ? exactSelection(
        RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultRenderers,
        runtimeHtmlDefaultRenderersGroup,
        leaves.sort((left, right) => left.ordinal - right.ordinal),
      )
    : null;
}

function exactEventModifierSelection(
  providerAttribution: ProviderAttributionIndex,
  inputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  useCount: number,
  reasons: RuntimeRegistrationRequirementReason[],
): RuntimeRegistrationRequirementSelection | null {
  if (useCount === 0) {
    return exactSelection(
      RuntimeRegistrationRequirementGroupKind.EventModifierRegistration,
      eventModifierConservativeGroup,
      [],
    );
  }
  const worlds = inputs.flatMap((input) => input.instructions == null
    ? []
    : [input.resource.compilation.compilerWorld.world.productHandle]
  );
  const providers = providerAttribution.uniqueCapabilityProviders(
    worlds,
    FrameworkRegistrationCapability.RuntimeHtmlDefaultBindingSyntax,
  );
  if (providers.length !== 1) {
    reasons.push(reason(
      RuntimeRegistrationRequirementReasonKind.ProviderAttributionAmbiguous,
      'EventModifierRegistration does not have one exact visible DefaultBindingSyntax provider.',
      worlds,
    ));
    return null;
  }
  const provider = providers[0]!;
  return exactSelection(
    RuntimeRegistrationRequirementGroupKind.EventModifierRegistration,
    eventModifierConservativeGroup,
    [{
      moduleSpecifier: '@aurelia/runtime-html',
      exportName: 'EventModifierRegistration',
      productHandle: provider.productHandle,
      identityHandle: provider.identityHandle,
      definitionProductHandle: null,
      definitionIdentityHandle: null,
      catalogProductHandle: null,
      providerAdmissionProductHandle: provider.productHandle,
      providerAdmissionIdentityHandle: provider.identityHandle,
      ordinal: 0,
      staticUseCount: useCount,
    }],
  );
}

function instructionResourceReference(instruction: TemplateInstruction): TemplateVisibleResourceReference | null {
  switch (instruction.instructionKind) {
    case TemplateInstructionKind.HydrateElement:
    case TemplateInstructionKind.HydrateAttribute:
    case TemplateInstructionKind.HydrateTemplateController:
      return instruction.resource;
    default:
      return null;
  }
}

function builtInEmissionForReference(
  reference: TemplateVisibleResourceReference,
  byDefinition: ReadonlyMap<ProductHandle, BuiltInResourceEmission>,
  byResource: ReadonlyMap<ProductHandle, BuiltInResourceEmission>,
): BuiltInResourceEmission | null {
  return reference.definitionProductHandle == null
    ? reference.resourceProductHandle == null ? null : byResource.get(reference.resourceProductHandle) ?? null
    : byDefinition.get(reference.definitionProductHandle) ?? null;
}

function addRequirementUse(
  uses: Map<string, RequirementUse>,
  compilerWorldProductHandle: ProductHandle,
  emission: BuiltInResourceEmission,
  count: number,
): void {
  const productHandle = emission.resource.productHandle;
  if (productHandle == null) return;
  const key = `${compilerWorldProductHandle}:${productHandle}`;
  const previous = uses.get(key);
  uses.set(key, {
    compilerWorldProductHandle,
    catalogProductHandle: emission.catalogProductHandle,
    targetProductHandle: productHandle,
    staticUseCount: (previous?.staticUseCount ?? 0) + count,
  });
}

function aggregateUses(
  uses: readonly RequirementUse[],
): ReadonlyMap<ProductHandle, {
  readonly catalogProductHandle: ProductHandle;
  readonly staticUseCount: number;
  readonly worlds: readonly ProductHandle[];
}> {
  const aggregate = new Map<ProductHandle, {
    catalogProductHandle: ProductHandle;
    staticUseCount: number;
    worlds: ProductHandle[];
  }>();
  for (const use of uses) {
    const existing = aggregate.get(use.targetProductHandle);
    if (existing == null) {
      aggregate.set(use.targetProductHandle, {
        catalogProductHandle: use.catalogProductHandle,
        staticUseCount: use.staticUseCount,
        worlds: [use.compilerWorldProductHandle],
      });
      continue;
    }
    existing.staticUseCount += use.staticUseCount;
    if (!existing.worlds.includes(use.compilerWorldProductHandle)) existing.worlds.push(use.compilerWorldProductHandle);
  }
  return aggregate;
}

interface ConfiguredSelection {
  readonly registrationAdmissionProductHandle: ProductHandle;
  readonly catalogProductHandles: readonly ProductHandle[];
}

class ProviderAttributionIndex {
  private readonly operationsByWorld = new Map<ProductHandle, readonly ContainerRegistrationOperation[]>();
  private readonly renderingContainerByWorld = new Map<ProductHandle, IdentityHandle | null>();
  private readonly providersByCatalogAndWorlds = new Map<string, ProviderIdentity | null>();
  private readonly admissionByProduct: ReadonlyMap<ProductHandle, RegistrationAdmissionProduct>;

  constructor(
    appEmission: AureliaAppWorldProjectEmission,
    inputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  ) {
    this.admissionByProduct = new Map(appEmission.appWorld.configuration.registrationAdmissions.map((admission) => [
      admission.productHandle,
      admission,
    ]));
    for (const input of inputs) {
      const world = input.resource.compilation.compilerWorld;
      this.renderingContainerByWorld.set(world.world.productHandle, world.rendering.container.identityHandle);
      this.operationsByWorld.set(
        world.world.productHandle,
        registrationOperationsVisibleToContainer(
          world.container,
          appEmission.appWorld.diWorld,
          appEmission.appWorld.containerChainFacts,
        ),
      );
      const { runtimeRendering, runtimeComposition } = input.resource.runtimeAnalysis;
      for (const { origin, capturedAttributeContextControllerProductHandle: handle } of runtimeComposition.spreads.compilations) {
        if (origin.kind === 'template' || handle == null) continue;
        const container = origin.kind === 'composition-host'
          ? runtimeRendering.readController(handle)?.containerFrame
          : runtimeComposition.composedControllers.find(controller => controller.productHandle === handle)?.containerFrame;
        if (container == null || container.identityHandle !== origin.resourceScope.container.identityHandle) continue;
        this.operationsByWorld.set(origin.compilerWorldProductHandle,
          registrationOperationsVisibleToContainer(container, appEmission.appWorld.diWorld, appEmission.containerChainFacts));
      }
    }
  }

  uniqueProvider(
    worldProductHandles: readonly ProductHandle[],
    catalogProductHandle: ProductHandle,
    selections: readonly ConfiguredSelection[],
    scope: 'compiler' | 'rendering' = 'compiler',
  ): ProviderIdentity | null {
    const worlds = [...new Set(worldProductHandles)].sort();
    const key = `${scope}\0${catalogProductHandle}\0${worlds.join('\0')}`;
    if (this.providersByCatalogAndWorlds.has(key)) {
      return this.providersByCatalogAndWorlds.get(key) ?? null;
    }
    const providers = new Map<ProductHandle, ProviderIdentity>();
    for (const worldProductHandle of worlds) {
      const visibleAdmissions = new Set(
        this.operations(worldProductHandle, scope).map((operation) => operation.admission.productHandle),
      );
      const candidates = selections.filter((selection) =>
        selection.catalogProductHandles.includes(catalogProductHandle)
        && visibleAdmissions.has(selection.registrationAdmissionProductHandle)
      );
      if (candidates.length !== 1) {
        this.providersByCatalogAndWorlds.set(key, null);
        return null;
      }
      const admission = this.admissionByProduct.get(candidates[0]!.registrationAdmissionProductHandle) ?? null;
      if (admission == null) {
        this.providersByCatalogAndWorlds.set(key, null);
        return null;
      }
      providers.set(admission.productHandle, {
        productHandle: admission.productHandle,
        identityHandle: admission.identityHandle,
      });
    }
    const provider = providers.size === 1 ? [...providers.values()][0]! : null;
    this.providersByCatalogAndWorlds.set(key, provider);
    return provider;
  }

  uniqueCapabilityProviders(
    worldProductHandles: readonly ProductHandle[],
    capability: FrameworkRegistrationCapability,
    scope: 'compiler' | 'rendering' = 'compiler',
  ): readonly ProviderIdentity[] {
    const providers = new Map<ProductHandle, ProviderIdentity>();
    for (const worldProductHandle of new Set(worldProductHandles)) {
      const candidates = this.operations(worldProductHandle, scope).filter((operation) => {
        const kind = frameworkRegistrationKindForOperation(operation);
        return kind != null && frameworkRegistrationCapabilitiesForKind(kind).includes(capability);
      });
      if (candidates.length !== 1) return [];
      providers.set(candidates[0]!.admission.productHandle, {
        productHandle: candidates[0]!.admission.productHandle,
        identityHandle: candidates[0]!.admission.identityHandle,
      });
    }
    return [...providers.values()];
  }

  private operations(
    worldProductHandle: ProductHandle,
    scope: 'compiler' | 'rendering' = 'compiler',
  ): readonly ContainerRegistrationOperation[] {
    const operations = this.operationsByWorld.get(worldProductHandle) ?? [];
    if (scope === 'compiler') return operations;
    const renderingContainer = this.renderingContainerByWorld.get(worldProductHandle);
    return operations.filter((operation) => operation.container.identityHandle === renderingContainer);
  }
}

function rendererLeaf(
  emission: BuiltInRuntimeRendererEmission,
  provider: ProviderIdentity,
  catalogProductHandle: ProductHandle,
  ordinal: number,
  staticUseCount: number,
): RuntimeRegistrationRequirementLeaf {
  const renderer = emission.renderer;
  return {
    moduleSpecifier: runtimeRendererPackageModuleSpecifier(renderer.packageId),
    exportName: renderer.targetName,
    productHandle: renderer.productHandle,
    identityHandle: renderer.identityHandle,
    definitionProductHandle: null,
    definitionIdentityHandle: null,
    catalogProductHandle,
    providerAdmissionProductHandle: provider.productHandle,
    providerAdmissionIdentityHandle: provider.identityHandle,
    ordinal,
    staticUseCount,
  };
}

function exactSelection(
  groupKind: RuntimeRegistrationRequirementGroupKind,
  conservativeGroup: RuntimeRegistrationRequirementGroupReference,
  leaves: readonly RuntimeRegistrationRequirementLeaf[],
): RuntimeRegistrationRequirementSelection {
  return {
    selectionKind: RuntimeRegistrationRequirementSelectionKind.ExactLeaves,
    groupKind,
    conservativeGroup,
    leaves,
    reasons: [],
  };
}

function conservativeSelection(
  groupKind: RuntimeRegistrationRequirementGroupKind,
  conservativeGroup: RuntimeRegistrationRequirementGroupReference,
  reasons: readonly RuntimeRegistrationRequirementReason[],
): RuntimeRegistrationRequirementSelection {
  return {
    selectionKind: RuntimeRegistrationRequirementSelectionKind.ConservativeGroup,
    groupKind,
    conservativeGroup,
    leaves: [],
    reasons: dedupeReasons(reasons),
  };
}
