import type { SemanticApp } from '../api/runtime.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { BuiltInResourcePackage } from '../resources/built-in-resources.js';
import { AU_COMPOSE_TARGET_NAME } from './au-compose-source.js';
import { readBuiltInVisibleTemplateResource } from './compiler-resource-lookup.js';
import { HydrateElementInstruction, InterpolationInstruction, PropertyBindingInstruction, SetPropertyInstruction } from './instruction-ir.js';
import {
  CompositionComponentResolutionKind, CompositionInputValueStateKind, CompositionLoadStateKind,
  type CompositionContext, type CompositionController,
} from './runtime-composition.js';
import { sameHydrateElementOwnership } from './runtime-hydrate-element-ownership.js';
import { boundCompositionTargets, finiteCompositionNames } from './runtime-composition-names.js';
import { RuntimeRendererSpreadCompileState } from './runtime-renderer.js';
import { RuntimeSpreadCompilationHandoffState } from './runtime-spread-compilation-handoff.js';
import { TemplateCompilerFrameworkBindingMode, TemplateCompilerFrameworkInstructionType } from './template-instruction-runtime-value.js';
import {
  RuntimeRegistrationRequirementReasonKind, runtimeRegistrationRequirementReason,
  type RuntimeRegistrationRequirementCompilerInput, type RuntimeRegistrationRequirementReason,
} from './runtime-registration-requirement-model.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Demand discovery uses selected built-in definition identities, never an authored resource name. */
export function semanticAppNeedsRuntimeCompositionAnalysis(app: SemanticApp): boolean {
  app.requireCurrent();
  return app.emission.templates.resources.some((resource) => resource.compilation.compiledTemplate.instructions.some(
    (instruction) => instruction instanceof HydrateElementInstruction
      && isRuntimeAuComposeInstruction(app.runtime.workspace.store, instruction),
  ));
}

/** Native runtime-html composition semantics apply only to the selected framework resource identity. */
export function isRuntimeAuComposeInstruction(store: ProductDetailReadView, instruction: HydrateElementInstruction): boolean {
  const resource = readBuiltInVisibleTemplateResource(store, instruction.resource);
  return resource?.packageId === BuiltInResourcePackage.RuntimeHtml && resource.targetName === AU_COMPOSE_TARGET_NAME;
}

interface CompositionOccurrence {
  readonly resource: TemplateResourceRuntimeAnalysisEmission;
  readonly context: CompositionContext;
  readonly controller: CompositionController;
}

/** Compiler demand for named composition over one current app generation, including all literal choice arms. */
export class RuntimeCompositionCompilerDemand {
  private readonly occurrences = new Map<ProductHandle, CompositionOccurrence[]>();
  private readonly compiledTemplates = new Map<ProductHandle, Set<ProductHandle>>();

  constructor(resources: readonly TemplateResourceRuntimeAnalysisEmission[], inputs: readonly RuntimeRegistrationRequirementCompilerInput[]) {
    for (const input of inputs) {
      const definition = input.resource.compilation.definition.productHandle;
      if (definition == null || input.family == null || input.instructions == null || input.unavailableReasons.length > 0
        || !input.family.isCurrent() || !input.instructions.isCurrent()) continue;
      let templates = this.compiledTemplates.get(definition);
      if (templates == null) this.compiledTemplates.set(definition, templates = new Set());
      templates.add(input.resource.compilation.compiledTemplate.compiledTemplate.productHandle);
    }
    for (const resource of resources) {
      const composition = resource.runtimeAnalysis.runtimeComposition;
      const controllers = new Map(composition.controllers.map((controller) => [controller.context.productHandle, controller]));
      for (const context of composition.contexts) {
        const controller = controllers.get(context.productHandle);
        if (context.instructionProductHandle == null || controller == null) continue;
        let occurrences = this.occurrences.get(context.instructionProductHandle);
        if (occurrences == null) this.occurrences.set(context.instructionProductHandle, occurrences = []);
        occurrences.push({ resource, context, controller });
      }
    }
  }

  reasonFor(input: RuntimeRegistrationRequirementCompilerInput, instruction: HydrateElementInstruction): RuntimeRegistrationRequirementReason | null {
    const refuse = (summary: string, keys: readonly string[] = []) => runtimeRegistrationRequirementReason(
      RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired,
      summary, [instruction.productHandle, AU_COMPOSE_TARGET_NAME, ...keys],
    );
    const literals = compositionLiteralInputs(input, instruction);
    if (typeof literals === 'string') return refuse(literals);
    const plan = input.spreadHandoff?.state === RuntimeSpreadCompilationHandoffState.Exact
      ? input.spreadHandoff.plansByInstruction.get(instruction) : null;
    const captures = instruction.captureSyntaxProductHandles.length > 0;
    const captureFailure = () => refuse([
      'AuCompose captured attributes require an exact composition-host spread compilation handoff.',
      input.spreadHandoff?.reasons[0]?.summary,
    ].filter(Boolean).join(' '));
    const authored = input.resource.compilation.compiledTemplate.instructions.filter(
      (candidate): candidate is HydrateElementInstruction => candidate instanceof HydrateElementInstruction
        && sameHydrateElementOwnership(instruction, candidate),
    );
    if (authored.length !== 1) return refuse('AuCompose browser-final instruction has no unique authored composition occurrence.');
    const occurrences = this.occurrences.get(authored[0]!.productHandle) ?? [];
    if (occurrences.length === 0) return refuse('AuCompose compiler demand requires the shared runtime composition inquiry.');
    for (const { context, controller, resource } of occurrences) {
      if (resource.runtimeAnalysis.controllerBind.sourceOperations.some((operation) =>
        operation.targetControllerProductHandle === context.hostControllerProductHandle,
      )) return refuse('AuCompose controller or component escapes through a runtime reference binding.', [context.productHandle]);
      if (literals.boundNames != null) {
        const analysis = resource.runtimeAnalysis;
        const host = analysis.runtimeRendering.readController(context.hostControllerProductHandle);
        const targets = host == null ? null : boundCompositionTargets(analysis.expressionWorld.projector.publication, analysis, host, context);
        const names = literals.boundNames;
        if (targets == null || targets.size !== names.size || [...targets.keys()].some(name => !names.has(name))) {
          return refuse('AuCompose authored and compiler-final bindings do not prove the same finite resource names.', [context.productHandle]);
        }
        for (const [name, target] of targets) {
          if (target == null) return refuse(`AuCompose component name '${name}' did not resolve to a visible custom-element definition.`,
            [context.productHandle, name]);
          if (!this.compiledTemplates.has(target)) return refuse(
            `AuCompose component name '${name}' selected a definition outside the exact emitted compiler cohort.`,
            [context.productHandle, target]);
        }
        if (!captures) continue;
        if (plan == null) return captureFailure();
        for (const [name, target] of targets) {
          const observed = analysis.runtimeComposition.spreads.compilations.filter(compilation =>
            compilation.origin.kind === 'composition-host' && compilation.origin.contextProductHandle === context.productHandle
            && compilation.targetDefinitionProductHandle === target);
          const invocation = observed.length === 1 ? observed[0] : null;
          if (invocation?.state === RuntimeRendererSpreadCompileState.NoCapturedAttributes
            && invocation.capturedSyntaxProductHandles.length === 0) continue;
          if (invocation?.state !== RuntimeRendererSpreadCompileState.Compiled || invocation.targetDefinitionIdentityHandle == null
            || !plan.cases.some(entry => entry.target.targetDefinitionMatch === 'explicit-definition'
              && entry.target.definitionIdentity === invocation.targetDefinitionIdentityHandle
              && entry.captureOrdinals.length === invocation.capturedSyntaxProductHandles.length
              && entry.captureOrdinals.every((ordinal, index) =>
                instruction.captureSyntaxProductHandles[ordinal] === invocation.capturedSyntaxProductHandles[index]))) {
            return refuse(`AuCompose component name '${name}' has no exact capture plan in this invocation.`,
              [context.productHandle, name]);
          }
        }
        continue;
      }
      if (captures && plan == null) return captureFailure();
      if (context.componentBinding != null || context.templateBinding != null
        || context.staticComponent !== literals.component || context.staticTemplate !== literals.template) {
        return refuse('AuCompose authored and compiler-final component/template inputs do not share literal authority.', [context.productHandle]);
      }
      if (context.loadState !== CompositionLoadStateKind.Ready) {
        return refuse('AuCompose input loading is not closed for this composition occurrence.', [context.productHandle]);
      }
      if (literals.component == null) {
        if (literals.template != null || controller.componentResolutionKind !== CompositionComponentResolutionKind.TemplateOnly) {
          return refuse('AuCompose template-only markup still requires runtime template compilation.', [context.productHandle]);
        }
        continue; // The existing compiler interface already closes null-template synthetic definitions.
      }
      if (context.componentInputValueStateKind !== CompositionInputValueStateKind.Closed
        || controller.componentResolutionKind !== CompositionComponentResolutionKind.StaticValue
        || controller.resolvedComponents.length !== 1) {
        return refuse('AuCompose literal resource name did not resolve to one closed custom-element definition.', [context.productHandle]);
      }
      const candidate = controller.resolvedComponents[0]!;
      if (candidate.compiledTemplateProductHandle == null
        || !this.compiledTemplates.get(candidate.definitionProductHandle)?.has(candidate.compiledTemplateProductHandle)) {
        return refuse('AuCompose selected a definition outside the exact emitted compiler cohort.', [context.productHandle, candidate.definitionProductHandle]);
      }
    }
    return null;
  }
}

function compositionLiteralInputs(
  input: RuntimeRegistrationRequirementCompilerInput,
  instruction: HydrateElementInstruction,
): { component: string | null; template: string | null; boundNames: ReadonlySet<string> | null } | string {
  const instructions = new Map(input.family?.instructions.map((entry) => [entry.productHandle, entry]));
  const literals: { component: string | null; template: string | null } = { component: null, template: null };
  let boundNames: ReadonlySet<string> | null = null;
  const unsupported = 'AuCompose component/template inputs are not confined to authored literal instructions.';
  for (const handle of instruction.bindableInstructionProductHandles) {
    const child = instructions.get(handle);
    if (child instanceof SetPropertyInstruction) {
      if (child.targetProperty === 'component' || child.targetProperty === 'template') {
        if (boundNames != null || literals[child.targetProperty] != null) return unsupported;
        literals[child.targetProperty] = child.value;
      }
    } else if (child instanceof PropertyBindingInstruction) {
      if (child.targetProperty === 'template') return unsupported;
      if (child.targetProperty !== 'component') continue;
      if (boundNames != null || literals.component != null || literals.template != null) return unsupported;
      const wire = input.instructions?.valueForInstruction(child);
      if (wire?.type !== TemplateCompilerFrameworkInstructionType.PropertyBinding
        || (wire.mode !== TemplateCompilerFrameworkBindingMode.OneTime && wire.mode !== TemplateCompilerFrameworkBindingMode.ToView)) {
        return 'AuCompose component binding must supply the component through a to-view or one-time binding.';
      }
      boundNames = finiteCompositionNames(wire.from);
      if (boundNames == null) return 'AuCompose component binding must choose only literal resource names, including every conditional branch.';
    } else if (child instanceof InterpolationInstruction) {
      if (child.target === 'component' || child.target === 'template') return unsupported;
    } else return unsupported;
  }
  return { ...literals, boundNames };
}
