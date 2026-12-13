import { evaluateStaticCallableCompletion, StaticCallableCompletionKind } from '../evaluation/function-execution.js';
import { EvaluationStringValue, readEvaluationTruthiness } from '../evaluation/values.js';
import type { KernelStore, KernelStoreRecord } from '../kernel/store.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import { bindProductDetailEnvelope } from '../kernel/product-details.js';
import { CompilerIdentity } from '../kernel/identity.js';
import { MaterializationRecord, MaterializedProduct } from '../kernel/materialization.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import { CustomElementCaptureKind, type CustomElementDefinition } from '../resources/custom-element-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import type { AttributeSyntax } from './attribute-syntax.js';
import { HtmlElement, HtmlNamespaceKind } from './html-ir.js';
import { SpreadTransferedBindingInstruction, type HydrateElementInstruction, type TemplateInstruction } from './instruction-ir.js';
import { TemplateCompilerSpreadCompileRequest, TemplateCompilerSpreadCompileState } from './compiler-world.js';
import type { TemplateCompilerWorldEmission } from './compiler-world-materializer.js';
import type { CompositionContext } from './runtime-composition.js';
import type { RuntimeControllerFrame } from './runtime-controller.js';
import type { RuntimeRenderingSourceSet } from './runtime-rendering-source.js';
import { RuntimeBindingIssuePublisher, type RuntimeBindingIssue } from './runtime-binding-issue.js';
import type { TemplateCompilerIssue } from './compiler-issue.js';
import type { TemplateExpressionParse, TemplateValueSite } from './value-site.js';
import { TemplateProductDetails } from './product-details.js';
import { RuntimeTemplateCompilerSpreadCompileHost } from './runtime-spread-compile-host.js';
import { RuntimeSpreadCompilation, indexRuntimeSpreadInstructionOrigins } from './runtime-spread-compilation.js';
import type { ProductHandle } from '../kernel/handles.js';
import { RuntimeRendererSpreadCompileState } from './runtime-renderer.js';
import { runtimeLocalName } from './runtime-dom-name.js';
import type { TemplateRuntimeAnalysisProjectContext } from './template-runtime-analysis-context.js';

/** Compiler invocations induced by composition; these do not claim composed binding activation or DOM execution. */
export class RuntimeCompositionSpreadEmission {
  static readonly empty = new RuntimeCompositionSpreadEmission();
  readonly compilations: RuntimeSpreadCompilation[] = [];
  readonly hosts: HtmlElement[] = [];
  readonly instructions: TemplateInstruction[] = [];
  readonly valueSites: TemplateValueSite[] = [];
  readonly expressionParses: TemplateExpressionParse[] = [];
  readonly compilerIssues: TemplateCompilerIssue[] = [];
  readonly bindingIssues: RuntimeBindingIssue[] = [];
  readonly records: KernelStoreRecord[] = [];
  readonly origins = new Map<ProductHandle, ProductHandle>();
}

export interface RuntimeCompositionSpreadRequest {
  readonly projectContext: TemplateRuntimeAnalysisProjectContext;
  /** Only a closed, materialized branch can supply the composed element's runtime locator. */
  readonly composedController: RuntimeControllerFrame | null;
  readonly localKey: string;
  readonly context: CompositionContext;
  readonly controller: RuntimeControllerFrame;
  readonly instruction: HydrateElementInstruction;
  readonly definition: CustomElementDefinition;
  /** Compiler services and resource lookups for AuCompose's own container, not the composed CE's scope. */
  readonly world: TemplateCompilerWorldEmission;
  readonly source: RuntimeRenderingSourceSet;
}

/** Mirror AuCompose's capture partition and invoke the existing captured-attribute compiler. */
export class RuntimeCompositionSpreadCompiler {
  constructor(private readonly store: KernelStore, private readonly publication: KernelPublicationContext) {}

  compile(request: RuntimeCompositionSpreadRequest, output: RuntimeCompositionSpreadEmission): void {
    const { context, controller, instruction, definition, world, source } = request;
    if (instruction.captureSyntaxProductHandles.length === 0) return;
    const local = `${request.localKey}:composition-spread`;
    const recordStart = output.records.length;
    const identity = this.store.handles.identity(`${local}:host`);
    const product = new MaterializedProduct(this.store.handles.product(`${local}:host`),
      KernelVocabulary.Template.HtmlNode.key, identity, null, source.provenanceHandle);
    const host = bindProductDetailEnvelope(new HtmlElement(
      runtimeLocalName(definition.name, HtmlNamespaceKind.Html), HtmlNamespaceKind.Html, [], [], false, null, null,
    ), product);
    output.hosts.push(host);
    output.records.push(new CompilerIdentity(identity, KernelVocabulary.Template.HtmlNode.key,
      context.identityHandle, null, 'composition-host'), product,
    new MaterializationRecord(this.store.handles.materialization(`${local}:host`), identity, [product.handle], []));

    const captures = instruction.captureSyntaxProductHandles.map(handle =>
      this.publication.readProductDetail(TemplateProductDetails.AttributeSyntax, handle));
    const retained: AttributeSyntax[] = [];
    const transferred: AttributeSyntax[] = [];
    let summary: string | null = null;
    if (captures.some(syntax => syntax == null)) {
      summary = 'AuCompose capture partition lost an original AttrSyntax product.';
    } else if (definition.capture.kind === CustomElementCaptureKind.Open) {
      summary = 'AuCompose capture partition requires a known capture setting.';
    } else {
      for (const syntax of captures as AttributeSyntax[]) {
        // Native partition uses property-name keys, NOT the compiler's bindable attribute alias lookup.
        // Bindable.from produces an ordinary object in RC2, so its inherited keys participate in `in` too.
        const isBindableKey = definition.bindables.some(bindable => bindable.name === syntax.target)
          || syntax.target in Object.prototype;
        const capture = !isBindableKey && captureForComposition(request, syntax.target);
        if (capture == null) {
          summary = `AuCompose capture predicate on '${definition.name}' is not proven stable for '${syntax.target}'. `
            + 'Use a synchronous filter of its attribute-name argument without external effects or mutable state.';
          retained.length = transferred.length = 0;
          break;
        }
        (capture ? retained : transferred).push(syntax);
      }
    }
    this.invoke(request, output, controller, world, new TemplateCompilerSpreadCompileRequest(
      local, controller.definitionProductHandle, transferred,
      { kind: 'composition-host', instruction, target: host }, definition.productHandle,
    ), retained, summary);
    if (retained.length > 0) this.forward(request, output, retained);
    indexRuntimeSpreadInstructionOrigins(output.records.slice(recordStart), output.origins);
  }

  /** SpreadRenderer invokes compileSpread again using the child's definition, captured partition and container. */
  private forward(
    request: RuntimeCompositionSpreadRequest,
    output: RuntimeCompositionSpreadEmission,
    retained: readonly AttributeSyntax[],
  ): void {
    const { composedController, projectContext, definition } = request;
    if (composedController?.containerFrame == null || composedController.definitionProductHandle !== definition.productHandle
      || retained.some(syntax => syntax.target === '...$attrs')) return;
    const child = projectContext.readResourceForDefinition(definition.productHandle);
    if (child == null) return;
    const sites = child.compiledTemplateEmission.instructions.filter(site => site instanceof SpreadTransferedBindingInstruction);
    // The handoff independently checks coverage against the final browser family, including changed or missing sites.
    if (sites.length !== 1) return;
    const instruction = sites[0]!;
    const targets = child.compiledTemplateEmission.compiledTemplate.targets.filter(target =>
      target.htmlNode?.productHandle === instruction.node.productHandle
      && projectContext.readInstructionSequence(target.instructionSequenceProductHandle)?.instructions.some(
        entry => entry.productHandle === instruction.productHandle));
    if (targets.length !== 1) return;
    const local = `${request.localKey}:composition-forward`;
    const world = projectContext.compilerWorldForRuntimeContainer(
      composedController.containerFrame, child.compilerWorld, local, instruction.sourceAddressHandle,
    );
    this.invoke(request, output, composedController, world, new TemplateCompilerSpreadCompileRequest(
      local, definition.productHandle, retained, { kind: 'template', instruction, target: targets[0]! }, null,
    ), [], null);
  }

  private invoke(
    request: RuntimeCompositionSpreadRequest,
    output: RuntimeCompositionSpreadEmission,
    controller: RuntimeControllerFrame,
    world: TemplateCompilerWorldEmission,
    invocation: TemplateCompilerSpreadCompileRequest,
    retained: readonly AttributeSyntax[],
    summary: string | null,
  ): void {
    const { context, instruction } = request;
    const site = invocation.origin;
    const parseStart = output.expressionParses.length;
    const compiled = summary == null ? world.templateCompiler.compileSpread(invocation, new RuntimeTemplateCompilerSpreadCompileHost(
      this.store, this.publication, world, request.source, new RuntimeBindingIssuePublisher(this.store), null,
      output.records, output.bindingIssues, output.compilerIssues, output.instructions, output.valueSites,
      output.expressionParses, instruction.productHandle, controller.productHandle, request.projectContext.compilerReadProjection,
    )) : null;
    const state = compiled == null ? RuntimeRendererSpreadCompileState.Open
      : compiled.state === TemplateCompilerSpreadCompileState.Compiled ? RuntimeRendererSpreadCompileState.Compiled
        : compiled.state === TemplateCompilerSpreadCompileState.NoCapturedAttributes ? RuntimeRendererSpreadCompileState.NoCapturedAttributes
          : compiled.state === TemplateCompilerSpreadCompileState.Invalid ? RuntimeRendererSpreadCompileState.Invalid
            : RuntimeRendererSpreadCompileState.Open;
    const requestor = controller.definitionProductHandle == null ? null
      : this.publication.readProductDetail(ResourceProductDetails.Definition, controller.definitionProductHandle);
    const target = site.kind === 'composition-host' ? site.target : site.target.htmlNode;
    const targetDefinitionHandle = invocation.targetDefinitionProductHandle ?? compiled?.effectiveTargetDefinitionProductHandle ?? null;
    const targetDefinition = targetDefinitionHandle == null ? null
      : this.publication.readProductDetail(ResourceProductDetails.Definition, targetDefinitionHandle);
    const origin = {
      contextProductHandle: context.productHandle,
      contextIdentityHandle: context.identityHandle,
      compilerWorldProductHandle: world.world.productHandle,
      resourceScope: world.resourceScope,
    };
    const hydration = controller.readHydrationContext();
    output.compilations.push(new RuntimeSpreadCompilation({
      state,
      origin: site.kind === 'composition-host'
        ? { ...origin, kind: 'composition-host', host: site.target,
            retainedCaptureSyntaxProductHandles: retained.map(syntax => syntax.productHandle) }
        : { ...origin, kind: 'composition-template', targetRenderTargetProductHandle: site.target.productHandle,
            targetRenderTargetIdentityHandle: site.target.identityHandle },
      requestorDefinitionProductHandle: controller.definitionProductHandle,
      requestorDefinitionIdentityHandle: requestor?.identityHandle ?? null,
      spreadInstructionProductHandle: site.instruction.productHandle,
      spreadInstructionIdentityHandle: site.instruction.identityHandle,
      capturedAttributeContextInstructionProductHandle: instruction.productHandle,
      capturedAttributeContextInstructionIdentityHandle: instruction.identityHandle,
      capturedAttributeContextControllerProductHandle: controller.productHandle,
      capturedAttributeContextControllerIdentityHandle: controller.identityHandle,
      hydrationContextProductHandle: hydration?.productHandle ?? null,
      hydrationContextIdentityHandle: hydration?.identityHandle ?? null,
      targetHtmlNodeProductHandle: target?.productHandle ?? null,
      targetHtmlNodeIdentityHandle: target?.identityHandle ?? null,
      targetDefinitionExplicit: invocation.targetDefinitionProductHandle != null,
      targetDefinitionProductHandle: targetDefinitionHandle,
      targetDefinitionIdentityHandle: targetDefinition?.identityHandle ?? null,
      capturedSyntaxProductHandles: invocation.capturedSyntaxes.map(syntax => syntax.productHandle),
      rootInstructionProductHandles: compiled?.instructions.map(value => value.productHandle) ?? [],
      createdInstructionProductHandles: compiled?.createdInstructions.map(value => value.productHandle) ?? [],
      expressionParseProductHandles: output.expressionParses.slice(parseStart).map(value => value.productHandle),
      summary: summary ?? compiled?.summary ?? null,
      reasonKinds: summary == null ? compiled?.reasonKinds ?? [] : [OpenSeamReasonKind.FeatureNotYetModeled],
    }));
  }
}

/** Unlike ordinary compiler classification, AuCompose calls this function again at each runtime activation. */
function captureForComposition(request: RuntimeCompositionSpreadRequest, name: string): boolean | null {
  const capture = request.definition.capture;
  if (capture.kind !== CustomElementCaptureKind.Predicate) return capture.kind === CustomElementCaptureKind.All;
  if (request.composedController == null || capture.predicateSlot == null) return null;
  const target = request.world.callableBindings.target(capture.predicateSlot);
  if (target == null) return null;
  const completion = evaluateStaticCallableCompletion(
    target, [new EvaluationStringValue(name, target.value.declaration)], null, { requireStableCapturedInputs: true },
  );
  const result = completion.evaluation?.value;
  return completion.kind === StaticCallableCompletionKind.Normal && result != null
    ? readEvaluationTruthiness(result)
    : null;
}
