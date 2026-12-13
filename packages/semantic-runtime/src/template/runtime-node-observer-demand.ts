import type { KernelStore } from '../kernel/store.js';
import { ObserverLocator, ObserverLocatorLookupRequest } from '../observation/observer-locator.js';
import type { CheckerTypeProjector } from '../type-system/checker-projector.js';
import { HydrateElementInstruction, PropertyBindingInstruction, type TemplateInstruction } from './instruction-ir.js';
import {
  RuntimeBindingTargetAccessLookup, RuntimeBindingTargetKind, targetAccessLookupForBindingMode,
} from './runtime-binding.js';
import { isRuntimeAuComposeInstruction } from './runtime-composition-compiler-demand.js';
import { runtimeNodeName } from './runtime-dom-name.js';
import {
  RuntimeRegistrationRequirementReasonKind,
  runtimeRegistrationRequirementReason,
  type RuntimeNodeObserverTarget,
  type RuntimeRegistrationRequirementCompilerInput,
  type RuntimeRegistrationRequirementReason,
} from './runtime-registration-requirement-model.js';
import { propertyRendererTargetObserver } from './runtime-renderer.js';
import type { TemplateCompilerContextFamilyValueRow } from './template-compiler-context-family-value.js';
import {
  TemplateCompilerFrameworkInstructionType as Instruction,
  type TemplateCompilerRuntimeInstructionValue,
} from './template-instruction-runtime-value.js';
import { CompilerTransformedTemplateElement } from './template-structure.js';

/**
 * Follow the same browser-final renderer visits as registration selection. Properties on a hydrated controller
 * target its view model, not the DOM element that hosts it. A spread or surrogate has no such positive witness.
 * The authored binding graph may predate a compiler hook; at topology depth it also lacks target access rows.
 */
export function nodeObserverDemandForFamily(
  store: KernelStore,
  projector: CheckerTypeProjector,
  input: RuntimeRegistrationRequirementCompilerInput,
  targets: RuntimeNodeObserverTarget[],
  reasons: RuntimeRegistrationRequirementReason[],
) {
  const { compilerWorld, definition } = input.resource.compilation;
  const compilerWorldProductHandle = compilerWorld.world.productHandle;
  const config = compilerWorld.world.observerLocatorConfiguration;
  let locator: ObserverLocator | undefined;
  const open = (key: string, summary: string, instruction?: TemplateInstruction): void => {
    reasons.push(runtimeRegistrationRequirementReason(
      RuntimeRegistrationRequirementReasonKind.NodeObserverDemandOpen, summary,
      [compilerWorldProductHandle, instruction?.productHandle ?? input.resource.compilation.localKey, key],
    ));
  };
  if (!config.node.isEmpty || config.objectAdapters.length || config.svgAnalyzer !== 'noop') {
    open('service-configuration', 'Application observation service configuration can change the native lookup.');
  }
  if (definition.processContent != null || compilerWorld.compilerHooks.entries.length || compilerWorld.compilerHooks.openReasons.length) {
    open('compiler-hook', 'A compiler hook can introduce or change observation demand.');
  }

  return (instruction: TemplateInstruction, value: TemplateCompilerRuntimeInstructionValue,
    receiver: TemplateCompilerContextFamilyValueRow | 'controller' | null): void => {
    if (receiver == null) {
      open('runtime-target', 'The spread or surrogate target is supplied at runtime.', instruction);
      return;
    }
    switch (value.type) {
      case Instruction.HydrateElement:
        if (value.captures.length || value.projections != null || !(instruction instanceof HydrateElementInstruction)
          || isRuntimeAuComposeInstruction(projector.publication, instruction)) {
          open('transfer', 'Composition, projection or capture can transfer the observation context.', instruction);
        }
        return;
      case Instruction.PropertyBinding:
      case Instruction.Interpolation: {
        // Native RCDATA holes use one ContentBinding per part on the explicit preview target.
        if (value.type === Instruction.Interpolation && value.isTextContent) return;
        if (value.from.$kind === 'BindingBehavior') {
          open('behavior', 'Binding behavior can change mode or supply a target observer.', instruction);
          return;
        }
        if (receiver === 'controller') return;
        const element = receiver.geometry.logicalTarget;
        if (!(element instanceof CompilerTransformedTemplateElement)) {
          open('non-element', 'The final target is not a native element.', instruction);
          return;
        }
        const nodeName = runtimeNodeName(element.tagName, element.namespace);
        // Named form controls (even ones outside the form) can shadow viewModel and nodeType in
        // getTarget and PropertyBindingRenderer. A tag alone does not establish either branch.
        if (nodeName === 'FORM' || element.customElementIs != null || element.tagName.includes('-')) {
          open('target-identity', 'The element can supply its own renderer target or override.', instruction);
          return;
        }
        // Class interpolation calls getAccessor in the constructor, before replacing the accessor.
        // A class property binding, in contrast, has its observer installed before bind.
        if (propertyRendererTargetObserver(instruction) != null) return;
        const lookup = instruction instanceof PropertyBindingInstruction
          ? targetAccessLookupForBindingMode(instruction.bindingMode)
          : RuntimeBindingTargetAccessLookup.Accessor;
        if (lookup === RuntimeBindingTargetAccessLookup.Open) {
          open('mode', 'The binding mode does not select a target lookup.', instruction);
          return;
        }
        // Use the ordinary selector without a TypeChecker. This must not publish type products or infer a
        // receiver from declarations. A descriptor-dependent lookup stays open.
        locator ??= new ObserverLocator(store, projector, config);
        const request = new ObserverLocatorLookupRequest(
          instruction.productHandle, lookup, RuntimeBindingTargetKind.Node, value.to, null, null,
          element.tagName, element.namespace, instruction.sourceAddressHandle,
        );
        const result = lookup === RuntimeBindingTargetAccessLookup.Accessor
          ? locator.getAccessor(request) : locator.getObserver(request);
        if (result.openReason != null) open('node-lookup', result.openReason, instruction);
        targets.push({
          compilerWorldProductHandle,
          instructionProductHandle: instruction.productHandle,
          nodeName,
          namespace: element.namespace,
          property: value.to,
          lookup,
          strategy: result.strategy,
        });
        return;
      }
      case Instruction.HydrateTemplateController:
      case Instruction.HydrateAttribute:
      case Instruction.SetAttribute:
      case Instruction.SetClassAttribute:
      case Instruction.SetStyleAttribute:
      case Instruction.SetProperty:
      case Instruction.ListenerBinding:
      case Instruction.TextBinding:
        return;
      case Instruction.IteratorBinding:
        if (receiver === 'controller') return;
        break;
    }
    open(instruction.instructionKind, `Native observation through ${instruction.instructionKind} is not closed.`, instruction);
  };
}
