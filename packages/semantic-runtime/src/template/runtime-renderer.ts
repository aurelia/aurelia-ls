import { auLink } from '../kernel/au-link.js';
import { tokenize, TokenType, isTokenIdent, isTokenWhiteSpaceOrComment, type CSSToken } from '@csstools/css-tokenizer';
import { runtimeClassNames } from '../strings.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import type { FieldProvenance } from '../kernel/provenance.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import {
  KernelVocabulary,
} from '../kernel/vocabulary.js';
import type { FrameworkRegistrationKind } from '../registration/registration-reference.js';
import type { RuntimeHydrationContext } from '../configuration/controller.js';
import {
  TemplateRenderTargetKind,
  type TemplateRenderTarget,
} from './compiled-template.js';
import {
  AttributeBindingInstruction,
  DispatchBindingInstruction,
  HydrateAttributeInstruction,
  HydrateElementInstruction,
  HydrateLetElementInstruction,
  HydrateTemplateControllerInstruction,
  InterpolationInstruction,
  IteratorBindingInstruction,
  IterateBindingInstruction,
  LetBindingInstruction,
  ListenerBindingInstruction,
  MultiAttrInstruction,
  nestedInstructionProductHandlesForInstructions,
  PropertyBindingInstruction,
  RefBindingInstruction,
  SetAttributeInstruction,
  SetClassAttributeInstruction,
  SetPropertyInstruction,
  SetStyleAttributeInstruction,
  SpreadTransferedBindingInstruction,
  SpreadValueBindingInstruction,
  StateBindingInstruction,
  StylePropertyBindingInstruction,
  TemplateBindingMode,
  TemplateInstructionKind,
  TextBindingInstruction,
  TranslationBindBindingInstruction,
  TranslationBindingInstruction,
  TranslationParametersBindingInstruction,
  type TemplateInstruction,
} from './instruction-ir.js';
import {
  AttributeBinding,
  ContentBinding,
  InterpolationBinding,
  IteratorBindingScopeEffect,
  IterateBinding,
  LetBinding,
  LetBindingScopeEffect,
  LetBindingTargetContext,
  ListenerBinding,
  PropertyBinding,
  RefBinding,
  RuntimeBindingReference,
  RuntimeBindingKind,
  RuntimeBindingScopeEffectKind,
  RuntimeBindingTargetAccessStrategy,
  RuntimeBindingTargetKind,
  RuntimeBindingTargetOperationAuthority,
  RuntimeBindingTargetOperationKind,
  SpreadBinding,
  SpreadValueBinding,
  StateBinding,
  StateDispatchBinding,
  TranslationBinding,
  type RuntimeBinding,
  type RuntimeBindingScopeEffect,
  RuntimeTargetOperation,
  RuntimeTargetOperationOwnerKind,
} from './runtime-binding.js';
import {
  hasSameNodeCustomAttributeHydration,
  hasSameNodeCustomElementHydration,
} from './runtime-ref-target.js';
import {
  RuntimeControllerCreationRequest,
  RuntimeControllerCreationKind,
  runtimeControllerCurrentRenderingReachability,
  type RuntimeControllerFrame,
} from './runtime-controller.js';
import {
  RuntimeRendererKind,
  RuntimeRendererReference,
} from './runtime-renderer-reference.js';
import { RuntimeHtmlRendererFrameworkErrorCode } from './framework-error-code.js';
import {
  RuntimeRendererIssueKind,
  RuntimeRendererIssuePhase,
} from './runtime-renderer-issue.js';
import { TemplateCompilerFrameworkInstructionType } from './template-instruction-runtime-value.js';

export const enum RuntimeRendererPackage {
  RuntimeHtml = 'runtime-html',
  I18n = 'i18n',
  State = 'state',
  UiVirtualization = 'ui-virtualization',
}

export const enum RuntimeRendererGroup {
  RuntimeHtmlDefaultRenderers = 'runtime-html-default-renderers',
  I18nTranslationRenderers = 'i18n-translation-renderers',
  StateDefaultRenderers = 'state-default-renderers',
  UiVirtualizationDefaultRenderers = 'ui-virtualization-default-renderers',
}

/** Whether a modeled renderer target can be imported from its owning package entrypoint. */
export const enum RuntimeRendererExportVisibility {
  Public = 'public',
  PackageInternal = 'package-internal',
}

export type RuntimeRendererField =
  | 'targetName'
  | 'exportVisibility'
  | 'rendererKind'
  | 'targetInstructionType'
  | 'targetInstructionKind'
  | 'runtimeBindingKind'
  | 'bindingKind'
  | 'scopeEffectKinds'
  | 'package'
  | 'group'
  | 'source';

/** Public package module that owns a modeled runtime renderer. */
export function runtimeRendererPackageModuleSpecifier(
  packageId: RuntimeRendererPackage,
): string {
  switch (packageId) {
    case RuntimeRendererPackage.RuntimeHtml:
      return '@aurelia/runtime-html';
    case RuntimeRendererPackage.I18n:
      return '@aurelia/i18n';
    case RuntimeRendererPackage.State:
      return '@aurelia/state';
    case RuntimeRendererPackage.UiVirtualization:
      return '@aurelia/ui-virtualization';
  }
}

export type BuiltInRuntimeRendererCatalogField =
  | 'package'
  | 'group'
  | 'renderers'
  | 'source';

export type ConfiguredBuiltInRuntimeRendererCatalogSelectionField =
  | 'registrationAdmission'
  | 'frameworkKind'
  | 'catalogs'
  | 'source';

export class RuntimeRendererAllocation {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
  ) {}
}

export class RuntimeRendererInstructionOwner {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly templateControllerName: string | null,
    readonly letTargetContext: LetBindingTargetContext,
    readonly rendererOverride: RuntimeRenderer | null,
  ) {}
}

export class RuntimeRendererRenderResult {
  readonly bindings: readonly RuntimeBinding[];

  constructor(
    bindings: RuntimeBinding | readonly RuntimeBinding[] | null = [],
    readonly scopeEffects: readonly RuntimeBindingScopeEffect[] = [],
    readonly createdControllers: readonly RuntimeControllerFrame[] = [],
    readonly targetOperations: readonly RuntimeTargetOperation[] = [],
  ) {
    this.bindings = bindings == null
      ? []
      : Array.isArray(bindings)
        ? bindings
        : [bindings];
  }

  static none(): RuntimeRendererRenderResult {
    return new RuntimeRendererRenderResult();
  }

  static binding(
    binding: RuntimeBinding,
    scopeEffects: readonly RuntimeBindingScopeEffect[] = [],
  ): RuntimeRendererRenderResult {
    return new RuntimeRendererRenderResult([binding], scopeEffects);
  }

  static manyBindings(
    bindings: readonly RuntimeBinding[],
    scopeEffects: readonly RuntimeBindingScopeEffect[] = [],
  ): RuntimeRendererRenderResult {
    return new RuntimeRendererRenderResult(bindings, scopeEffects);
  }

  static targetOperation(
    targetOperation: RuntimeTargetOperation,
  ): RuntimeRendererRenderResult {
    return new RuntimeRendererRenderResult([], [], [], [targetOperation]);
  }

  get binding(): RuntimeBinding | null {
    return this.bindings[0] ?? null;
  }
}

export const enum RuntimeRendererSpreadCompileState {
  /** The owning hydration instruction has no captured attributes to spend. */
  NoCapturedAttributes = 'no-captured-attributes',
  /** Captured attributes were compiled into dynamic spread instructions. */
  Compiled = 'compiled',
  /** Captured-attribute compilation is recognized but not fully materialized. */
  Open = 'open',
  /** Captured-attribute compilation reached a closed framework refusal already published as an issue. */
  Invalid = 'invalid',
}

export interface RuntimeRendererSpreadCompileRequest {
  readonly local: string;
  readonly instruction: SpreadTransferedBindingInstruction;
  readonly binding: SpreadBinding;
  readonly target: TemplateRenderTarget;
  readonly targetController: RuntimeControllerFrame;
  readonly hydrationContext: RuntimeHydrationContext | null;
}

export class RuntimeRendererSpreadCompileResult {
  constructor(
    readonly state: RuntimeRendererSpreadCompileState,
    /** Root dynamic instructions returned by TemplateCompiler.compileSpread for the current spread transfer. */
    readonly instructions: readonly TemplateInstruction[],
    /** Every dynamic instruction allocated for this compile, including inner instructions wrapped by SpreadElementProp. */
    readonly createdInstructions: readonly TemplateInstruction[],
    readonly summary: string | null,
    readonly addressHandle: AddressHandle | null,
    readonly reasonKinds: readonly OpenSeamReasonKind[] = [],
  ) {}

  static noCapturedAttributes(addressHandle: AddressHandle | null): RuntimeRendererSpreadCompileResult {
    return new RuntimeRendererSpreadCompileResult(
      RuntimeRendererSpreadCompileState.NoCapturedAttributes,
      [],
      [],
      null,
      addressHandle,
      [],
    );
  }

  static open(
    summary: string,
    addressHandle: AddressHandle | null,
    reasonKinds: readonly OpenSeamReasonKind[] = [],
  ): RuntimeRendererSpreadCompileResult {
    return new RuntimeRendererSpreadCompileResult(
      RuntimeRendererSpreadCompileState.Open,
      [],
      [],
      summary,
      addressHandle,
      reasonKinds,
    );
  }

  static invalid(summary: string, addressHandle: AddressHandle | null): RuntimeRendererSpreadCompileResult {
    return new RuntimeRendererSpreadCompileResult(
      RuntimeRendererSpreadCompileState.Invalid,
      [],
      [],
      summary,
      addressHandle,
      [],
    );
  }

  static compiled(
    instructions: readonly TemplateInstruction[],
    createdInstructions: readonly TemplateInstruction[],
    addressHandle: AddressHandle | null,
  ): RuntimeRendererSpreadCompileResult {
    return new RuntimeRendererSpreadCompileResult(
      RuntimeRendererSpreadCompileState.Compiled,
      instructions,
      createdInstructions,
      null,
      addressHandle,
      [],
    );
  }
}

export interface RuntimeRenderingRun {
  readonly provenanceHandle: ProvenanceHandle;

  allocate(local: string): RuntimeRendererAllocation;

  createChildController(input: RuntimeControllerCreationRequest): RuntimeControllerFrame | null;

  compileSpread(input: RuntimeRendererSpreadCompileRequest): RuntimeRendererSpreadCompileResult;

  recordOpenInstruction(
    local: string,
    ownerHandle: IdentityHandle,
    summary: string,
    addressHandle: AddressHandle | null,
    reasonKinds: readonly OpenSeamReasonKind[],
  ): void;

  recordRendererIssue(
    local: string,
    renderer: RuntimeRendererReference,
    instruction: TemplateInstruction,
    phase: RuntimeRendererIssuePhase,
    issueKind: RuntimeRendererIssueKind,
    message: string,
    frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode | null,
    sourceAddressHandle: AddressHandle | null,
  ): void;

  readInstruction(productHandle: ProductHandle): TemplateInstruction | null;

  consumeInstruction(productHandle: ProductHandle): void;

  renderInstruction(
    local: string,
    instruction: TemplateInstruction,
    owner: RuntimeRendererInstructionOwner | null,
    renderingController: RuntimeControllerFrame,
    targetController: RuntimeControllerFrame,
    target: TemplateRenderTarget,
    bindingOwner?: RuntimeBinding | null,
    hydrationContext?: RuntimeHydrationContext | null,
    targetInstructions?: readonly TemplateInstruction[],
  ): void;
}

export class RuntimeRendererInvocation {
  constructor(
    readonly local: string,
    readonly instruction: TemplateInstruction,
    readonly renderer: RuntimeRenderer,
    readonly owner: RuntimeRendererInstructionOwner | null,
    readonly renderingController: RuntimeControllerFrame,
    readonly targetController: RuntimeControllerFrame,
    readonly target: TemplateRenderTarget,
    readonly run: RuntimeRenderingRun,
    readonly hydrationContext: RuntimeHydrationContext | null = targetController.readHydrationContext(),
    readonly targetInstructions: readonly TemplateInstruction[] = [],
  ) {}

  allocateBinding(): RuntimeRendererAllocation {
    return this.run.allocate(this.local);
  }

  allocateScopeEffect(suffix: string): RuntimeRendererAllocation {
    return this.run.allocate(`${this.local}:${suffix}`);
  }

  allocateTargetOperation(suffix = 'target-operation'): RuntimeRendererAllocation {
    return this.run.allocate(`${this.local}:${suffix}`);
  }

  createChildController(
    localSuffix: string,
    creationKind: RuntimeControllerCreationKind,
    instruction: HydrateElementInstruction | HydrateAttributeInstruction | HydrateTemplateControllerInstruction,
  ): RuntimeControllerFrame | null {
    return this.run.createChildController(new RuntimeControllerCreationRequest(
      `${this.local}:${localSuffix}`,
      creationKind,
      instruction,
      this.renderingController,
    ));
  }

  compileSpread(
    localSuffix: string,
    instruction: SpreadTransferedBindingInstruction,
    binding: SpreadBinding,
  ): RuntimeRendererSpreadCompileResult {
    return this.run.compileSpread({
      local: `${this.local}:${localSuffix}`,
      instruction,
      binding,
      target: this.target,
      targetController: this.targetController,
      hydrationContext: this.hydrationContext,
    });
  }

  recordOpenInstruction(
    localSuffix: string,
    summary: string,
    addressHandle: AddressHandle | null,
    reasonKinds: readonly OpenSeamReasonKind[],
  ): void {
    this.run.recordOpenInstruction(
      `${this.local}:${localSuffix}`,
      this.instruction.identityHandle,
      summary,
      addressHandle,
      reasonKinds,
    );
  }

  recordRendererIssue(
    localSuffix: string,
    issueKind: RuntimeRendererIssueKind,
    message: string,
    frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode | null,
    sourceAddressHandle: AddressHandle | null = this.instruction.sourceAddressHandle,
  ): void {
    this.run.recordRendererIssue(
      `${this.local}:${localSuffix}`,
      this.renderer.toReference(),
      this.instruction,
      RuntimeRendererIssuePhase.Render,
      issueKind,
      message,
      frameworkErrorCode,
      sourceAddressHandle,
    );
  }

  readInstruction(productHandle: ProductHandle): TemplateInstruction | null {
    return this.run.readInstruction(productHandle);
  }

  consumeInstruction(productHandle: ProductHandle): void {
    this.run.consumeInstruction(productHandle);
  }

  renderNestedInstructionByHandle(
    productHandle: ProductHandle,
    localSuffix: string,
    owner: RuntimeRendererInstructionOwner | null,
    targetController: RuntimeControllerFrame,
  ): void {
    const instruction = this.run.readInstruction(productHandle);
    if (instruction == null) {
      return;
    }
    this.run.consumeInstruction(productHandle);
    this.run.renderInstruction(
      `${this.local}:${localSuffix}`,
      instruction,
      owner,
      this.renderingController,
      targetController,
      this.target,
      null,
      this.hydrationContext,
      this.targetInstructions,
    );
  }

  renderCompiledSpreadInstructions(
    localSuffix: string,
    instructions: readonly TemplateInstruction[],
    bindingOwner: RuntimeBinding,
  ): void {
    instructions.forEach((instruction, index) => {
      const hydrationContext = instruction instanceof SpreadTransferedBindingInstruction
        ? this.hydrationContext?.parent ?? null
        : this.hydrationContext;
      this.run.renderInstruction(
        `${this.local}:${localSuffix}:${index}`,
        instruction,
        null,
        this.renderingController,
        this.targetController,
        this.target,
        bindingOwner,
        hydrationContext,
        instructions,
      );
    });
  }

  inputForChildInstruction(
    localSuffix: string,
    instruction: TemplateInstruction,
    owner: RuntimeRendererInstructionOwner | null,
  ): RuntimeRendererInvocation {
    return new RuntimeRendererInvocation(
      `${this.local}:${localSuffix}`,
      instruction,
      this.renderer,
      owner,
      this.renderingController,
      this.targetController,
      this.target,
      this.run,
      this.hydrationContext,
      this.targetInstructions,
    );
  }

}

export class BuiltInRuntimeRendererCatalog {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly packageId: RuntimeRendererPackage,
    readonly group: RuntimeRendererGroup,
    readonly renderers: readonly RuntimeRenderer[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<BuiltInRuntimeRendererCatalogField>[] = [],
  ) {}
}

export class ConfiguredBuiltInRuntimeRendererCatalogSelection {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly registrationAdmissionProductHandle: ProductHandle,
    readonly frameworkKind: FrameworkRegistrationKind,
    readonly catalogProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<ConfiguredBuiltInRuntimeRendererCatalogSelectionField>[] = [],
  ) {}
}

@auLink('runtime-html:SetPropertyRenderer')
export class SetPropertyRenderer {
  readonly targetName = 'SetPropertyRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.SetProperty;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SetProperty;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SetProperty;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSetPropertyTargetOperation(input);
  }
}

@auLink('runtime-html:CustomElementRenderer')
export class CustomElementRenderer {
  readonly targetName = 'CustomElementRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.CustomElement;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.HydrateElement;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.HydrateElement;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    if (!(input.instruction instanceof HydrateElementInstruction)) {
      return RuntimeRendererRenderResult.none();
    }
    const childController = input.createChildController(
      'custom-element-controller',
      RuntimeControllerCreationKind.CustomElement,
      input.instruction,
    );
    if (childController == null) {
      return RuntimeRendererRenderResult.none();
    }
    const owner = new RuntimeRendererInstructionOwner(
      input.instruction.productHandle,
      input.instruction.identityHandle,
      null,
      LetBindingTargetContext.OverrideContext,
      null,
    );
    renderOwnedBindingInstructions(input, input.instruction.bindableInstructionProductHandles, 'bindable', owner, childController);
    return new RuntimeRendererRenderResult([], [], [childController]);
  }
}

@auLink('runtime-html:CustomAttributeRenderer')
export class CustomAttributeRenderer {
  readonly targetName = 'CustomAttributeRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.CustomAttribute;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.HydrateAttribute;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.HydrateAttribute;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    if (!(input.instruction instanceof HydrateAttributeInstruction)) {
      return RuntimeRendererRenderResult.none();
    }
    const childController = input.createChildController(
      'custom-attribute-controller',
      RuntimeControllerCreationKind.CustomAttribute,
      input.instruction,
    );
    if (childController == null) {
      return RuntimeRendererRenderResult.none();
    }
    const owner = new RuntimeRendererInstructionOwner(
      input.instruction.productHandle,
      input.instruction.identityHandle,
      null,
      LetBindingTargetContext.OverrideContext,
      null,
    );
    renderOwnedBindingInstructions(input, input.instruction.bindingInstructionProductHandles, 'property', owner, childController);
    return new RuntimeRendererRenderResult([], [], [childController]);
  }
}

@auLink('runtime-html:TemplateControllerRenderer')
export class TemplateControllerRenderer {
  readonly targetName = 'TemplateControllerRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.TemplateController;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.HydrateTemplateController;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.HydrateTemplateController;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    if (!(input.instruction instanceof HydrateTemplateControllerInstruction)) {
      return RuntimeRendererRenderResult.none();
    }
    const childController = input.createChildController(
      'template-controller',
      RuntimeControllerCreationKind.TemplateController,
      input.instruction,
    );
    if (childController == null) {
      return RuntimeRendererRenderResult.none();
    }
    const owner = new RuntimeRendererInstructionOwner(
      input.instruction.productHandle,
      input.instruction.identityHandle,
      input.instruction.controllerName,
      LetBindingTargetContext.OverrideContext,
      null,
    );
    renderOwnedBindingInstructions(input, input.instruction.bindingInstructionProductHandles, 'property', owner, childController);
    return new RuntimeRendererRenderResult([], [], [childController]);
  }
}

function renderOwnedBindingInstructions(
  input: RuntimeRendererInvocation,
  handles: readonly ProductHandle[],
  localPrefix: string,
  owner: RuntimeRendererInstructionOwner,
  childController: RuntimeControllerFrame,
): void {
  const instructions = handles
    .map((handle) => input.readInstruction(handle))
    .filter((instruction): instruction is TemplateInstruction => instruction != null);
  const nestedInstructionHandles = new Set(nestedInstructionProductHandlesForInstructions(instructions));
  handles.forEach((handle, index) => {
    if (nestedInstructionHandles.has(handle)) {
      return;
    }
    input.renderNestedInstructionByHandle(handle, `${localPrefix}:${index}`, owner, childController);
  });
}

@auLink('runtime-html:LetElementRenderer')
export class LetElementRenderer {
  readonly targetName = 'LetElementRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.LetElement;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.HydrateLetElement;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.HydrateLetElement;
  readonly runtimeBindingKind = RuntimeBindingKind.Let;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Let.key;
  readonly scopeEffectKinds = [RuntimeBindingScopeEffectKind.Let] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    if (!(input.instruction instanceof HydrateLetElementInstruction)) {
      return RuntimeRendererRenderResult.none();
    }
    const owner = new RuntimeRendererInstructionOwner(
      input.instruction.productHandle,
      input.instruction.identityHandle,
      null,
      input.instruction.toBindingContext ? LetBindingTargetContext.BindingContext : LetBindingTargetContext.OverrideContext,
      input.renderer,
    );
    const bindings: RuntimeBinding[] = [];
    const effects: RuntimeBindingScopeEffect[] = [];
    input.instruction.instructionProductHandles.forEach((handle, index) => {
      const child = input.readInstruction(handle);
      if (!(child instanceof LetBindingInstruction)) {
        return;
      }
      input.consumeInstruction(handle);
      const childResult = renderLetRuntimeBinding(input.inputForChildInstruction(`let:${index}`, child, owner));
      bindings.push(...childResult.bindings);
      effects.push(...childResult.scopeEffects);
    });
    return RuntimeRendererRenderResult.manyBindings(bindings, effects);
  }
}

@auLink('runtime-html:RefBindingRenderer')
export class RefBindingRenderer {
  readonly targetName = 'RefBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.RefBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.RefBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.RefBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Ref;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Ref.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderRefRuntimeBinding(input);
  }
}

@auLink('runtime-html:InterpolationBindingRenderer')
export class InterpolationBindingRenderer {
  readonly targetName = 'InterpolationBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.InterpolationBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.Interpolation;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.Interpolation;
  readonly runtimeBindingKind = RuntimeBindingKind.Interpolation;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Interpolation.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderInterpolationRuntimeBinding(input);
  }
}

@auLink('runtime-html:PropertyBindingRenderer')
export class PropertyBindingRenderer {
  readonly targetName = 'PropertyBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.PropertyBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.PropertyBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.PropertyBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Property;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Property.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderPropertyRuntimeBinding(input);
  }
}

@auLink('runtime-html:IteratorBindingRenderer')
export class IteratorBindingRenderer {
  readonly targetName = 'IteratorBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.IteratorBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.IteratorBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.IteratorBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Property;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Iterator.key;
  readonly scopeEffectKinds = [RuntimeBindingScopeEffectKind.Iterator] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderPropertyRuntimeBinding(input);
  }
}

@auLink('ui-virtualization:IterateBindingRenderer')
export class IterateBindingRenderer {
  readonly targetName = 'IterateBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.PackageInternal;
  readonly rendererKind = RuntimeRendererKind.IterateBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.VirtualizationIterateBinding;
  readonly packageId = RuntimeRendererPackage.UiVirtualization;
  readonly group = RuntimeRendererGroup.UiVirtualizationDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.IteratorBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Iterate;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Iterator.key;
  readonly scopeEffectKinds = [RuntimeBindingScopeEffectKind.Iterator] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    const instruction = input.instruction;
    if (!(instruction instanceof IterateBindingInstruction)) return RuntimeRendererRenderResult.none();
    consumeIteratorTailInstructions(input, instruction);
    const allocation = input.allocateBinding();
    const effect = iteratorScopeEffect(input, instruction, allocation, RuntimeBindingKind.Iterate);
    return new RuntimeRendererRenderResult(new IterateBinding(
      allocation.productHandle,
      allocation.identityHandle,
      instruction.productHandle,
      input.renderer.toReference(),
      instruction.node,
      instruction.attribute,
      instruction.iterableExpressionProductHandle,
      [effect.toReference()],
      instruction.sourceAddressHandle,
    ), [effect]);
  }
}

@auLink('runtime-html:TextBindingRenderer')
export class TextBindingRenderer {
  readonly targetName = 'TextBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.TextBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.TextBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.TextBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Content;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Content.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderContentRuntimeBinding(input);
  }
}

@auLink('runtime-html:ListenerBindingRenderer')
export class ListenerBindingRenderer {
  readonly targetName = 'ListenerBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.ListenerBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.ListenerBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.ListenerBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Listener;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Listener.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderListenerRuntimeBinding(input);
  }
}

@auLink('runtime-html:SetAttributeRenderer')
export class SetAttributeRenderer {
  readonly targetName = 'SetAttributeRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.SetAttribute;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SetAttribute;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SetAttribute;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSetAttributeTargetOperation(input);
  }
}

@auLink('runtime-html:SetClassAttributeRenderer')
export class SetClassAttributeRenderer {
  readonly targetName = 'SetClassAttributeRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.SetClassAttribute;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SetClassAttribute;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SetClassAttribute;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSetClassAttributeTargetOperation(input);
  }
}

@auLink('runtime-html:SetStyleAttributeRenderer')
export class SetStyleAttributeRenderer {
  readonly targetName = 'SetStyleAttributeRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.SetStyleAttribute;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SetStyleAttribute;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SetStyleAttribute;
  readonly runtimeBindingKind = null;
  readonly semanticBindingKindKey = null;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSetStyleAttributeTargetOperation(input);
  }
}

@auLink('runtime-html:StylePropertyBindingRenderer')
export class StylePropertyBindingRenderer {
  readonly targetName = 'StylePropertyBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.StylePropertyBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.StylePropertyBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.StylePropertyBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Property;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.StyleProperty.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderPropertyRuntimeBinding(input);
  }
}

@auLink('runtime-html:AttributeBindingRenderer')
export class AttributeBindingRenderer {
  readonly targetName = 'AttributeBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.AttributeBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.AttributeBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.AttributeBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Attribute;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Attribute.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderAttributeRuntimeBinding(input);
  }
}

@auLink('runtime-html:SpreadRenderer')
export class SpreadRenderer {
  readonly targetName = 'SpreadRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.Spread;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SpreadTransferedBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SpreadTransferedBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Spread;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Spread.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSpreadRuntimeBinding(input);
  }
}

@auLink('runtime-html:SpreadValueRenderer')
export class SpreadValueRenderer {
  readonly targetName = 'SpreadValueRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.PackageInternal;
  readonly rendererKind = RuntimeRendererKind.SpreadValue;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.SpreadValueBinding;
  readonly packageId = RuntimeRendererPackage.RuntimeHtml;
  readonly group = RuntimeRendererGroup.RuntimeHtmlDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.SpreadValueBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.SpreadValue;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.SpreadValue.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderSpreadValueRuntimeBinding(input);
  }
}

@auLink('i18n:TranslationBindingRenderer')
export class TranslationBindingRenderer {
  readonly targetName = 'TranslationBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.TranslationBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.TranslationBinding;
  readonly packageId = RuntimeRendererPackage.I18n;
  readonly group = RuntimeRendererGroup.I18nTranslationRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.TranslationBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Translation;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Translation.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderTranslationRuntimeBinding(input);
  }
}

@auLink('i18n:TranslationBindBindingRenderer')
export class TranslationBindBindingRenderer {
  readonly targetName = 'TranslationBindBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.TranslationBindBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.TranslationBindBinding;
  readonly packageId = RuntimeRendererPackage.I18n;
  readonly group = RuntimeRendererGroup.I18nTranslationRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.TranslationBindBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.Translation;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.Translation.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderTranslationRuntimeBinding(input);
  }
}

@auLink('i18n:TranslationParametersBindingRenderer')
export class TranslationParametersBindingRenderer {
  readonly targetName = 'TranslationParametersBindingRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.TranslationParametersBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.TranslationParametersBinding;
  readonly packageId = RuntimeRendererPackage.I18n;
  readonly group = RuntimeRendererGroup.I18nTranslationRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.TranslationParametersBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.TranslationParameters;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.TranslationParameters.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderTranslationRuntimeBinding(input);
  }
}

@auLink('state:StateBindingInstructionRenderer')
export class StateBindingInstructionRenderer {
  readonly targetName = 'StateBindingInstructionRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.StateBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.StateBinding;
  readonly packageId = RuntimeRendererPackage.State;
  readonly group = RuntimeRendererGroup.StateDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.StateBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.State;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.State.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderStateRuntimeBinding(input);
  }
}

@auLink('state:DispatchBindingInstructionRenderer')
export class DispatchBindingInstructionRenderer {
  readonly targetName = 'DispatchBindingInstructionRenderer';
  readonly exportVisibility = RuntimeRendererExportVisibility.Public;
  readonly rendererKind = RuntimeRendererKind.DispatchBinding;
  readonly targetInstructionType = TemplateCompilerFrameworkInstructionType.DispatchBinding;
  readonly packageId = RuntimeRendererPackage.State;
  readonly group = RuntimeRendererGroup.StateDefaultRenderers;
  readonly targetInstructionKind = TemplateInstructionKind.DispatchBinding;
  readonly runtimeBindingKind = RuntimeBindingKind.StateDispatch;
  readonly semanticBindingKindKey = KernelVocabulary.Binding.StateDispatch.key;
  readonly scopeEffectKinds = [] as const;

  constructor(
    readonly productHandle: ProductHandle | null = null,
    readonly identityHandle: IdentityHandle | null = null,
    readonly sourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<RuntimeRendererField>[] = [],
  ) {}

  toReference(): RuntimeRendererReference {
    return rendererReference(this);
  }

  render(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
    return renderDispatchRuntimeBinding(input);
  }
}

export type RuntimeRenderer =
  | SetPropertyRenderer
  | CustomElementRenderer
  | CustomAttributeRenderer
  | TemplateControllerRenderer
  | LetElementRenderer
  | RefBindingRenderer
  | InterpolationBindingRenderer
  | PropertyBindingRenderer
  | IteratorBindingRenderer
  | IterateBindingRenderer
  | TextBindingRenderer
  | ListenerBindingRenderer
  | SetAttributeRenderer
  | SetClassAttributeRenderer
  | SetStyleAttributeRenderer
  | StylePropertyBindingRenderer
  | AttributeBindingRenderer
  | SpreadRenderer
  | SpreadValueRenderer
  | TranslationBindingRenderer
  | TranslationBindBindingRenderer
  | TranslationParametersBindingRenderer
  | StateBindingInstructionRenderer
  | DispatchBindingInstructionRenderer;

export const RuntimeHtmlDefaultRenderers = [
  new PropertyBindingRenderer(),
  new IteratorBindingRenderer(),
  new RefBindingRenderer(),
  new InterpolationBindingRenderer(),
  new SetPropertyRenderer(),
  new CustomElementRenderer(),
  new CustomAttributeRenderer(),
  new TemplateControllerRenderer(),
  new LetElementRenderer(),
  new ListenerBindingRenderer(),
  new AttributeBindingRenderer(),
  new SetAttributeRenderer(),
  new SetClassAttributeRenderer(),
  new SetStyleAttributeRenderer(),
  new StylePropertyBindingRenderer(),
  new TextBindingRenderer(),
  new SpreadRenderer(),
  new SpreadValueRenderer(),
] as const;

export const I18nTranslationRenderers = [
  new TranslationBindingRenderer(),
  new TranslationBindBindingRenderer(),
  new TranslationParametersBindingRenderer(),
] as const;

export const StateDefaultRenderers = [
  new StateBindingInstructionRenderer(),
  new DispatchBindingInstructionRenderer(),
] as const;

export const UiVirtualizationDefaultRenderers = [new IterateBindingRenderer()] as const;

function rendererReference(renderer: RuntimeRenderer): RuntimeRendererReference {
  return new RuntimeRendererReference(
    renderer.rendererKind,
    renderer.productHandle,
    renderer.identityHandle,
    renderer.targetInstructionKind,
    renderer.sourceAddressHandle,
  );
}

function renderSetPropertyTargetOperation(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SetPropertyInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const targetClosed = input.targetController.viewModel != null;
  return RuntimeRendererRenderResult.targetOperation(renderRendererTargetOperation(
    input,
    RuntimeBindingTargetOperationKind.PropertySet,
    targetClosed ? RuntimeBindingTargetKind.ControllerViewModel : RuntimeBindingTargetKind.Unknown,
    targetClosed ? null : 'SetPropertyRenderer.render uses getTarget(controller), but the semantic controller frame has no closed view-model target.',
    null,
    input.targetController.productHandle,
    instruction.attribute.rawName ?? instruction.targetProperty,
    instruction.targetProperty,
    instruction.value,
    [instruction.targetProperty],
  ));
}

function renderSetAttributeTargetOperation(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SetAttributeInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const isSurrogate = input.target.targetKind === TemplateRenderTargetKind.Surrogate;
  return RuntimeRendererRenderResult.targetOperation(renderRendererTargetOperation(
    input,
    RuntimeBindingTargetOperationKind.AttributeSet,
    isSurrogate
      ? RuntimeBindingTargetKind.Host
      : instruction.node.productHandle == null ? RuntimeBindingTargetKind.Unknown : RuntimeBindingTargetKind.Node,
    !isSurrogate && instruction.node.productHandle == null
      ? 'SetAttributeRenderer.render received a target instruction whose authored HTML node is not closed.'
      : null,
    isSurrogate ? null : instruction.node,
    isSurrogate ? input.renderingController.productHandle : null,
    instruction.targetAttribute,
    instruction.targetAttribute,
    instruction.value,
    [instruction.targetAttribute],
  ));
}

function renderSetClassAttributeTargetOperation(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SetClassAttributeInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const isSurrogate = input.target.targetKind === TemplateRenderTargetKind.Surrogate;
  return RuntimeRendererRenderResult.targetOperation(renderRendererTargetOperation(
    input,
    RuntimeBindingTargetOperationKind.ClassListAdd,
    isSurrogate
      ? RuntimeBindingTargetKind.Host
      : instruction.node.productHandle == null ? RuntimeBindingTargetKind.Unknown : RuntimeBindingTargetKind.Node,
    !isSurrogate && instruction.node.productHandle == null
      ? 'SetClassAttributeRenderer.render received a target instruction whose authored HTML node is not closed.'
      : null,
    isSurrogate ? null : instruction.node,
    isSurrogate ? input.renderingController.productHandle : null,
    instruction.attribute.rawName ?? 'class',
    'classList',
    instruction.value,
    runtimeClassNames(instruction.value),
  ));
}

function renderSetStyleAttributeTargetOperation(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SetStyleAttributeInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const isSurrogate = input.target.targetKind === TemplateRenderTargetKind.Surrogate;
  return RuntimeRendererRenderResult.targetOperation(renderRendererTargetOperation(
    input,
    RuntimeBindingTargetOperationKind.StyleCssTextAppend,
    isSurrogate
      ? RuntimeBindingTargetKind.Host
      : instruction.node.productHandle == null ? RuntimeBindingTargetKind.Unknown : RuntimeBindingTargetKind.Node,
    !isSurrogate && instruction.node.productHandle == null
      ? 'SetStyleAttributeRenderer.render received a target instruction whose authored HTML node is not closed.'
      : null,
    isSurrogate ? null : instruction.node,
    isSurrogate ? input.renderingController.productHandle : null,
    instruction.attribute.rawName ?? 'style',
    'cssText',
    instruction.value,
    affectedStyleNamesFromCssText(instruction.value),
  ));
}

function renderRendererTargetOperation(
  input: RuntimeRendererInvocation,
  operationKind: RuntimeBindingTargetOperationKind,
  targetKind: RuntimeBindingTargetKind,
  openReason: string | null,
  targetNode: RuntimeTargetOperation['targetNode'],
  targetControllerProductHandle: ProductHandle | null,
  targetAttribute: string,
  targetProperty: string,
  value: string,
  affectedNames: readonly string[],
): RuntimeTargetOperation {
  const allocation = input.allocateTargetOperation();
  return new RuntimeTargetOperation(
    allocation.productHandle,
    allocation.identityHandle,
    RuntimeTargetOperationOwnerKind.RuntimeRenderer,
    null,
    input.renderer.toReference(),
    input.instruction.productHandle,
    targetKind,
    targetNode,
    targetControllerProductHandle,
    targetAttribute,
    targetProperty,
    value,
    openReason == null ? operationKind : RuntimeBindingTargetOperationKind.Open,
    affectedNames,
    runtimeControllerCurrentRenderingReachability(input.renderingController),
    openReason == null
      ? RuntimeBindingTargetOperationAuthority.RuntimeRendererImplementation
      : RuntimeBindingTargetOperationAuthority.Open,
    openReason,
    input.instruction.sourceAddressHandle,
  );
}

function affectedStyleNamesFromCssText(cssText: string): readonly string[] {
  const names = new Set<string>();
  const closers: TokenType[] = [];
  let head: CSSToken | undefined;
  let inValue = false;
  for (const token of tokenize({ css: cssText })) {
    if (isTokenWhiteSpaceOrComment(token)) continue;
    const kind = token[0];
    if (closers.length === 0) {
      if (kind === TokenType.Semicolon) {
        head = undefined;
        inValue = false;
      } else if (head === undefined) {
        head = token;
      } else if (!inValue) {
        if (kind === TokenType.Colon && isTokenIdent(head)) {
          const name = head[4].value;
          names.add(name.startsWith('--') ? name : name.toLowerCase());
        }
        inValue = true;
      }
    }
    if (kind === TokenType.Function || kind === TokenType.OpenParen) closers.push(TokenType.CloseParen);
    else if (kind === TokenType.OpenCurly) closers.push(TokenType.CloseCurly);
    else if (kind === TokenType.OpenSquare) closers.push(TokenType.CloseSquare);
    else if (kind === closers.at(-1)) closers.pop();
  }
  return [...names];
}

/** PropertyBindingRenderer installs this observer before bind on a native target. Interpolation does not. */
export function propertyRendererTargetObserver(instruction: TemplateInstruction): RuntimeBindingTargetAccessStrategy | null {
  return instruction instanceof PropertyBindingInstruction && instruction.targetProperty === 'class'
    ? RuntimeBindingTargetAccessStrategy.ClassAttributeAccessor
    : null;
}

function renderPropertyRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof PropertyBindingInstruction)
    && !(instruction instanceof IteratorBindingInstruction)
    && !(instruction instanceof StylePropertyBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const semanticBindingKindKey = input.renderer.semanticBindingKindKey;
  if (semanticBindingKindKey == null) {
    return RuntimeRendererRenderResult.none();
  }

  const allocation = input.allocateBinding();
  let effect: IteratorBindingScopeEffect | null = null;
  if (instruction instanceof IteratorBindingInstruction) {
    consumeIteratorTailInstructions(input, instruction);
    effect = iteratorScopeEffect(input, instruction, allocation, RuntimeBindingKind.Property);
  }

  return new RuntimeRendererRenderResult(
    new PropertyBinding(
      allocation.productHandle,
      allocation.identityHandle,
      instruction.productHandle,
      input.renderer.toReference(),
      instruction.node,
      instruction.attribute,
      instruction.targetProperty,
      instruction instanceof IteratorBindingInstruction
        ? instruction.iterableExpressionProductHandle
        : instruction.expressionProductHandle,
      instruction instanceof IteratorBindingInstruction
        ? TemplateBindingMode.ToView
        : instruction instanceof StylePropertyBindingInstruction
          ? TemplateBindingMode.ToView
          : instruction.bindingMode,
      propertyRendererTargetObserver(instruction),
      semanticBindingKindKey,
      instruction instanceof PropertyBindingInstruction ? instruction.command : null,
      effect == null ? [] : [effect.toReference()],
      instruction.sourceAddressHandle,
    ),
    effect == null ? [] : [effect],
  );
}

function iteratorScopeEffect(
  input: RuntimeRendererInvocation,
  instruction: IteratorBindingInstruction,
  allocation: RuntimeRendererAllocation,
  bindingKind: RuntimeBindingKind,
): IteratorBindingScopeEffect {
  const effectAllocation = input.allocateScopeEffect('iterator-effect');
  return new IteratorBindingScopeEffect(
    effectAllocation.productHandle,
    effectAllocation.identityHandle,
    new RuntimeBindingReference(bindingKind, allocation.productHandle, allocation.identityHandle, instruction.sourceAddressHandle),
    input.owner?.productHandle ?? instruction.productHandle,
    instruction.localNames,
    instruction.objectBindingSourceKeys,
    instruction.iterableExpressionProductHandle,
    input.owner?.templateControllerName ?? null,
    instruction.sourceAddressHandle,
  );
}

function consumeIteratorTailInstructions(
  input: RuntimeRendererInvocation,
  instruction: IteratorBindingInstruction,
): void {
  instruction.tailInstructionProductHandles.forEach((handle, index) => {
    const tail = input.readInstruction(handle);
    if (tail == null) {
      input.recordOpenInstruction(
        `iterator-tail:${index}:missing`,
        `Iterator binding tail instruction '${handle}' could not be hydrated for runtime Rendering.`,
        instruction.sourceAddressHandle,
        [OpenSeamReasonKind.RuntimeRenderingProductMissing],
      );
      return;
    }
    input.consumeInstruction(tail.productHandle);
    if (!(tail instanceof MultiAttrInstruction)) {
      input.recordOpenInstruction(
        `iterator-tail:${index}:unexpected`,
        `Iterator binding tail instruction '${handle}' was not a MultiAttrInstruction.`,
        tail.sourceAddressHandle,
        [OpenSeamReasonKind.RuntimeRenderingProductMissing],
      );
    }
  });
}

function renderAttributeRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof AttributeBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new AttributeBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.attr,
    instruction.target,
    instruction.expressionProductHandle,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderLetRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof LetBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  const targetContext = input.owner?.letTargetContext ?? LetBindingTargetContext.OverrideContext;
  const effectAllocation = input.allocateScopeEffect('let-effect');
  const effect = new LetBindingScopeEffect(
    effectAllocation.productHandle,
    effectAllocation.identityHandle,
    new RuntimeBindingReference(RuntimeBindingKind.Let, allocation.productHandle, allocation.identityHandle, instruction.sourceAddressHandle),
    input.owner?.productHandle ?? instruction.productHandle,
    instruction.target,
    instruction.expressionProductHandle,
    instruction.literalValue,
    targetContext,
    instruction.sourceAddressHandle,
    instruction.targetSourceAddressHandle,
  );
  return new RuntimeRendererRenderResult(
    new LetBinding(
      allocation.productHandle,
      allocation.identityHandle,
      instruction.productHandle,
      input.renderer.toReference(),
      instruction.node,
      instruction.attribute,
      instruction.target,
      instruction.expressionProductHandle,
      instruction.literalValue,
      targetContext,
      [effect.toReference()],
      instruction.sourceAddressHandle,
      instruction.targetSourceAddressHandle,
    ),
    [effect],
  );
}

function renderListenerRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof ListenerBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new ListenerBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.eventName,
    instruction.eventNameSourceAddressHandle,
    instruction.expressionProductHandle,
    instruction.strategy,
    instruction.eventModifier,
    instruction.eventModifierSourceAddressHandle,
    instruction.command,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderInterpolationRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof InterpolationInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  if (instruction.textContentSources != null) {
    // InterpolationBindingRenderer creates ContentBinding instances here, not one property binding.
    return new RuntimeRendererRenderResult(instruction.textContentSources.map((source, index) => {
      const allocation = input.run.allocate(`${input.local}:content:${index}`);
      return new ContentBinding(
        allocation.productHandle,
        allocation.identityHandle,
        instruction.productHandle,
        input.renderer.toReference(),
        instruction.node,
        instruction.expressionProductHandles[0]!,
        index,
        [],
        source,
      );
    }));
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new InterpolationBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.target,
    instruction.expressionProductHandles,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderRefRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof RefBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const targetIssue = refTargetIssue(input, instruction);
  if (targetIssue != null) {
    input.recordRendererIssue(
      targetIssue.localSuffix,
      targetIssue.issueKind,
      targetIssue.message,
      targetIssue.frameworkErrorCode,
      instruction.targetSourceAddressHandle ?? instruction.sourceAddressHandle,
    );
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new RefBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.target,
    instruction.targetSourceAddressHandle,
    instruction.expressionProductHandle,
    [],
    instruction.sourceAddressHandle,
  ));
}

interface RefTargetIssue {
  readonly localSuffix: string;
  readonly issueKind: RuntimeRendererIssueKind;
  readonly message: string;
  readonly frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode;
}

function refTargetIssue(
  input: RuntimeRendererInvocation,
  instruction: RefBindingInstruction,
): RefTargetIssue | null {
  switch (instruction.target) {
    case 'element':
      return null;
    case 'view':
      return {
        localSuffix: 'unsupported-view-ref',
        issueKind: RuntimeRendererIssueKind.NotSupportedViewRefApi,
        message: 'view.ref is not supported by runtime-html.',
        frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode.NotSupportedViewRefApi,
      };
    case 'controller':
    case 'component': {
      return hasSameNodeCustomElementHydration(input.targetInstructions, instruction.node)
        ? null
        : {
          localSuffix: 'ref-host-not-custom-element',
          issueKind: RuntimeRendererIssueKind.RefHostIsNotCustomElement,
          message: `${instruction.target}.ref requires a custom element or containerless host.`,
          frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode.NodeIsNotHost,
        };
    }
    default:
      return namedRefTargetIssue(input, instruction);
  }
}

function namedRefTargetIssue(
  input: RuntimeRendererInvocation,
  instruction: RefBindingInstruction,
): RefTargetIssue | null {
  if (hasSameNodeCustomAttributeHydration(input.targetInstructions, instruction.node, instruction.target)) {
    return null;
  }
  if (!hasSameNodeCustomElementHydration(input.targetInstructions, instruction.node)) {
    return {
      localSuffix: 'named-ref-host-not-custom-element',
      issueKind: RuntimeRendererIssueKind.NamedRefHostIsNotCustomElement,
      message: `Ref target '${instruction.target}' could not fall back to a custom element controller because the ref host is not a custom element.`,
      frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode.NodeIsNotHost2,
    };
  }
  return hasSameNodeCustomElementHydration(input.targetInstructions, instruction.node, instruction.target)
    ? null
    : {
      localSuffix: 'ref-target-not-found',
      issueKind: RuntimeRendererIssueKind.RefTargetNotFound,
      message: `Ref target '${instruction.target}' was not found amongst the target API.`,
      frameworkErrorCode: RuntimeHtmlRendererFrameworkErrorCode.RefNotFound,
    };
}

function renderContentRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof TextBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new ContentBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.expressionProductHandle,
    instruction.expressionChainIndex,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderSpreadRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SpreadTransferedBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  const spreadBinding = new SpreadBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    [],
    instruction.sourceAddressHandle,
  );
  const spreadCompile = input.compileSpread('compile-spread', instruction, spreadBinding);
  if (spreadCompile.state === RuntimeRendererSpreadCompileState.Open && spreadCompile.summary != null) {
    input.recordOpenInstruction('compile-spread', spreadCompile.summary, spreadCompile.addressHandle, spreadCompile.reasonKinds);
  }
  if (spreadCompile.state === RuntimeRendererSpreadCompileState.Compiled) {
    input.renderCompiledSpreadInstructions('compiled-spread', spreadCompile.instructions, spreadBinding);
  }
  return new RuntimeRendererRenderResult(spreadBinding);
}

function renderSpreadValueRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof SpreadValueBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  if (instruction.target !== '$bindables') {
    input.recordRendererIssue(
      'invalid-target',
      RuntimeRendererIssueKind.SpreadingInvalidTarget,
      `Invalid spread target ${instruction.target}.`,
      RuntimeHtmlRendererFrameworkErrorCode.SpreadingInvalidTarget,
      instruction.targetSourceAddressHandle ?? instruction.sourceAddressHandle,
    );
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new SpreadValueBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.target,
    instruction.expressionProductHandle,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderTranslationRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof TranslationBindingInstruction)
    && !(instruction instanceof TranslationBindBindingInstruction)
    && !(instruction instanceof TranslationParametersBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  const isParameterContext = instruction instanceof TranslationParametersBindingInstruction;
  return new RuntimeRendererRenderResult(new TranslationBinding(
    isParameterContext ? RuntimeBindingKind.TranslationParameters : RuntimeBindingKind.Translation,
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.target,
    instruction instanceof TranslationBindingInstruction ? instruction.rawExpression : null,
    instruction instanceof TranslationBindingInstruction ? null : instruction.expressionProductHandle,
    isParameterContext,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderStateRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof StateBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new StateBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.target,
    instruction.rawExpression,
    instruction.storeName,
    instruction.storeNameSourceAddressHandle,
    instruction.expressionProductHandle,
    [],
    instruction.sourceAddressHandle,
  ));
}

function renderDispatchRuntimeBinding(input: RuntimeRendererInvocation): RuntimeRendererRenderResult {
  const instruction = input.instruction;
  if (!(instruction instanceof DispatchBindingInstruction)) {
    return RuntimeRendererRenderResult.none();
  }
  const allocation = input.allocateBinding();
  return new RuntimeRendererRenderResult(new StateDispatchBinding(
    allocation.productHandle,
    allocation.identityHandle,
    instruction.productHandle,
    input.renderer.toReference(),
    instruction.node,
    instruction.attribute,
    instruction.eventName,
    instruction.rawExpression,
    instruction.storeName,
    instruction.storeNameSourceAddressHandle,
    instruction.expressionProductHandle,
    [],
    instruction.sourceAddressHandle,
  ));
}
