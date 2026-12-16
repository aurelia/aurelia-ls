import { SemanticClaim } from '../kernel/claim.js';
import type { ComputationDomainReadProjection } from '../kernel/computation-lifecycle.js';
import type { ProductHandle } from '../kernel/handles.js';
import { InstructionIdentity } from '../kernel/identity.js';
import { MaterializedProduct } from '../kernel/materialization.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { KernelStoreBatch, type KernelStore, type KernelStoreRecord } from '../kernel/store.js';
import { KernelPublicationPlan, publishProductDetails, type KernelPublicationContext } from '../kernel/publication.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import { CustomAttributeDefinition } from '../resources/custom-attribute-definition.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import type { ExpressionType } from '../expression/ast.js';
import type { SourceSpan } from '../expression/source-span.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { camelCaseAttributeName } from './attribute-mapper.js';
import { AttributeClassificationKind, type AttributeSyntax } from './attribute-syntax.js';
import { selectTemplateAttributeValueSite, TemplateAttributeEmptyValueBindingPolicy } from './attribute-value-site-selection.js';
import { BindingCommandLoweringMaterializer } from './binding-command-lowering-materializer.js';
import { TemplateCompilerReadView, TemplateCompilerScopeClosureState, TemplateCompilerWorldAuthority } from './compiler-read-view.js';
import { unknownBindingCommandDecisionIssue } from './attribute-classification-decision.js';
import {
  BindingCommandBuildInfo,
  BindingCommandInstructionAllocation,
  BindingCommandIteratorParse,
  BindingCommandLoweringState,
  type BindingCommandTailSyntax,
  BindingCommandBuildResult,
  type BindingCommandBuildContext,
  type BindingCommandExecutable,
} from './binding-command-execution.js';
import type { TemplateCompilerWorldEmission } from './compiler-world-materializer.js';
import {
  type TemplateCompilerSpreadCompileRequest,
  type TemplateCompilerSpreadCompileHost,
  TemplateCompilerSpreadCompileResult,
  type TemplateCompilerService,
} from './compiler-world.js';
import type { TemplateBindableReference } from './compiler-world-reference.js';
import { readVisibleTemplateResourceDefinition } from './compiler-resource-lookup.js';
import { HtmlAttribute, HtmlElement, HtmlElementAttributeOwner, type HtmlNodeReference } from './html-ir.js';
import { templateElementLookupNameFromAttributes } from './special-attribute-source.js';
import {
  HydrateAttributeInstruction,
  InterpolationInstruction,
  SetAttributeInstruction,
  SetClassAttributeInstruction,
  SetPropertyInstruction,
  SetStyleAttributeInstruction,
  SpreadElementPropBindingInstruction,
  SpreadTransferedBindingInstruction,
  TemplateInstructionKind,
  type TemplateInstruction,
} from './instruction-ir.js';
import { instructionKindKeyFor } from './instruction-vocabulary.js';
import { TemplateProductDetails } from './product-details.js';
import {
  type TemplateExpressionParse,
  type TemplateValueSite,
  TemplateValueSiteKind,
} from './value-site.js';
import {
  TemplateValueSitePublicationRequest,
  TemplateValueSitePublisher,
} from './value-site-publication.js';
import type { RuntimeRenderingSourceSet } from './runtime-rendering-source.js';
import {
  RuntimeHtmlBindingFrameworkErrorCode,
  TemplateCompilerFrameworkErrorCode,
} from './framework-error-code.js';
import {
  type TemplateCompilerIssue,
  TemplateCompilerIssueKind,
  TemplateCompilerIssuePhase,
} from './compiler-issue.js';
import {
  TemplateCompilerIssuePublisher,
} from './compiler-issue-publication.js';
import {
  RuntimeBindingIssueKind,
  RuntimeBindingIssuePhase,
  type RuntimeBindingIssuePublisher,
} from './runtime-binding-issue.js';
import type { RuntimeBindingIssue } from './runtime-binding-issue.js';
import type {
  SpreadBinding,
} from './runtime-binding.js';
import type { CompilerBindingCommandResource } from './syntax-resource-materializer.js';

export class RuntimeTemplateCompilerSpreadCompileHost implements TemplateCompilerSpreadCompileHost {
  private readonly valueSitePublisher: TemplateValueSitePublisher;
  private readonly compilerIssuePublisher: TemplateCompilerIssuePublisher;
  private readonly stagedRecords: KernelStoreRecord[] = [];
  private readonly stagedInstructions: TemplateInstruction[] = [];
  private readonly stagedValueSites: TemplateValueSite[] = [];
  private readonly stagedExpressionParses: TemplateExpressionParse[] = [];
  private readonly inlineBindings: {
    local: string;
    records: readonly KernelStoreRecord[];
    site: TemplateValueSite;
    result: ReturnType<BindingCommandLoweringMaterializer['lowerMultiBindingSite']>;
  }[] = [];
  private instructionIndex = 0;
  private expressionIndex = 0;

  constructor(
    private readonly store: KernelStore,
    private readonly publication: KernelPublicationContext,
    private readonly world: TemplateCompilerWorldEmission,
    private readonly source: RuntimeRenderingSourceSet,
    private readonly bindingIssuePublisher: RuntimeBindingIssuePublisher,
    /** Null while a compiler invocation precedes any rendered SpreadBinding. */
    private readonly bindingOwner: SpreadBinding | null,
    private readonly records: KernelStoreRecord[],
    private readonly bindingIssues: RuntimeBindingIssue[],
    private readonly compilerIssues: TemplateCompilerIssue[],
    private readonly dynamicInstructions: TemplateInstruction[],
    private readonly dynamicValueSites: TemplateValueSite[],
    private readonly dynamicExpressionParses: TemplateExpressionParse[],
    private readonly capturedAttributeContextInstructionProductHandle: ProductHandle,
    private readonly capturedAttributeContextControllerProductHandle: ProductHandle,
    private readonly compilerReadProjection: ComputationDomainReadProjection,
  ) {
    this.valueSitePublisher = new TemplateValueSitePublisher(publication);
    this.compilerIssuePublisher = new TemplateCompilerIssuePublisher(store);
  }

  compileSpread(
    request: TemplateCompilerSpreadCompileRequest,
    _compiler: TemplateCompilerService,
  ): TemplateCompilerSpreadCompileResult {
    const targetNode = this.targetNode(request);
    if (targetNode == null) {
      return TemplateCompilerSpreadCompileResult.open(
        request,
        'TemplateCompiler.compileSpread could not hydrate the target HTMLElement for captured attribute compilation.',
        [OpenSeamReasonKind.FeatureNotYetModeled],
      );
    }

    // HtmlElement carries only attribute references. AttrMapper needs the receiving element's values
    // (notably INPUT.type), even when the binding syntax came from a different template.
    const owner = readSpreadAttributeOwner(this.publication, targetNode);
    if (owner == null) {
      return TemplateCompilerSpreadCompileResult.open(request, 'Captured binding target lost its attribute values.',
        [OpenSeamReasonKind.BindingTargetProductMissing]);
    }
    const targetDefinition = this.targetDefinition(request, owner);
    const attributeInstructions: HydrateAttributeInstruction[] = [];
    const rootInstructions: TemplateInstruction[] = [];
    const createdInstructions: TemplateInstruction[] = [];
    for (const syntax of request.capturedSyntaxes) {
      const compiled = this.compileCapturedSyntax(request, syntax, owner, targetDefinition);
      if (compiled instanceof TemplateCompilerSpreadCompileResult) {
        this.publishInlineBindingProducts(false);
        return compiled;
      }
      for (const instruction of compiled.rootInstructions) {
        if (instruction instanceof HydrateAttributeInstruction) attributeInstructions.push(instruction);
        else rootInstructions.push(instruction);
      }
      createdInstructions.push(...compiled.createdInstructions);
    }
    this.publishInlineBindingProducts(true);
    this.commitStagedOutputs();
    return TemplateCompilerSpreadCompileResult.compiled(
      request,
      [...attributeInstructions, ...rootInstructions],
      createdInstructions,
      targetDefinition?.productHandle ?? null,
    );
  }

  private compileCapturedSyntax(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    owner: HtmlElementAttributeOwner,
    targetDefinition: CustomElementDefinition | null,
  ): SpreadCompileInstructionSet | TemplateCompilerSpreadCompileResult {
    const targetNode = owner.element;
    const target = syntax.target;
    if (target === '...$attrs') {
      const instruction = this.createInstruction(request, syntax, TemplateInstructionKind.SpreadTransferedBinding, 'spread-transfered-binding',
        (allocation) => new SpreadTransferedBindingInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          syntax.sourceAddressHandle,
        ));
      return instructionSet([instruction]);
    }

    const command = this.commandMatch(syntax);
    if (syntax.command != null && command == null) {
      const read = this.compilerReads().readBindingCommand(syntax.command);
      if (read.value == null && read.observation.closure.state === TemplateCompilerScopeClosureState.Closed
        && read.observation.validate().isCurrent) {
        const issue = unknownBindingCommandDecisionIssue(syntax.command);
        this.publishBindingCommandIssue(request, syntax, BindingCommandBuildResult.invalid(
          issue.message, issue.frameworkErrorCode, issue.issueKind), syntax.commandSourceAddressHandle ?? syntax.sourceAddressHandle);
        return TemplateCompilerSpreadCompileResult.invalid(request, issue.message);
      }
      return TemplateCompilerSpreadCompileResult.open(request, `Captured binding command '${syntax.command}' could not be resolved.`,
        [OpenSeamReasonKind.BindingTargetProductMissing]);
    }
    if (command != null && command.executable.ignoreAttr == null) {
      return TemplateCompilerSpreadCompileResult.open(request, `Captured binding command '${command.executable.name}' has an unresolved ignoreAttr policy.`,
        [OpenSeamReasonKind.BindingCommandExecutableBodyOpen]);
    }
    if (command != null && command.executable.ignoreAttr) {
      return this.commandInstructions(request, syntax, owner, null, null, command);
    }

    if (targetDefinition != null) {
      const bindable = this.world.resourceResolver.bindables(targetDefinition).attr(target);
      if (bindable != null) {
        const inner = command == null
          ? instructionSet([this.bindableValueInstruction(request, syntax, targetNode, bindable.definition.name)])
          : this.commandInstructions(request, syntax, owner, bindable, targetDefinition.productHandle, command);
        if (inner instanceof TemplateCompilerSpreadCompileResult) {
          return inner;
        }
        return this.wrapSpreadElementPropInstructions(request, syntax, targetNode, inner.rootInstructions);
      }
    }

    const attributeResource = this.world.resourceResolver.attr(target);
    const currentAttributeDefinition = readVisibleTemplateResourceDefinition(this.publication, attributeResource);
    const attributeDefinition = currentAttributeDefinition instanceof CustomAttributeDefinition
      ? currentAttributeDefinition
      : null;
    if (attributeDefinition != null) {
      if (attributeDefinition.isTemplateController) {
        this.publishSpreadTemplateControllerIssue(request, syntax, target, targetNode);
        return TemplateCompilerSpreadCompileResult.invalid(
          request,
          `SpreadBinding.addChild does not allow captured template controller '${target}' to be spread onto '${targetNode.tagName}'.`,
        );
      }
      const props = this.customAttributeInstructions(request, syntax, owner, attributeDefinition, command);
      if (props instanceof TemplateCompilerSpreadCompileResult) {
        return props;
      }
      const instruction = this.createInstruction(request, syntax, TemplateInstructionKind.HydrateAttribute, 'hydrate-attribute',
        (allocation) => new HydrateAttributeInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          target,
          attributeDefinition.name,
          attributeDefinition.aliases.some((alias) => alias.name === target) ? target : null,
          this.world.templateCompiler.resolveResources
            ? attributeResource?.toReference() ?? null
            : null,
          props.rootInstructions.map((prop) => prop.productHandle),
          syntax.sourceAddressHandle,
        ));
      return {
        rootInstructions: [instruction],
        createdInstructions: [instruction, ...props.createdInstructions],
      };
    }

    if (command != null) {
      return this.commandInstructions(request, syntax, owner, null, null, command);
    }

    return instructionSet([this.plainAttributeInstruction(request, syntax, targetNode)]);
  }

  private customAttributeInstructions(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    owner: HtmlElementAttributeOwner,
    definition: CustomAttributeDefinition,
    command: SpreadCommandMatch | null,
  ): SpreadCompileInstructionSet | TemplateCompilerSpreadCompileResult {
    const target = owner.element;
    const primary = this.world.resourceResolver.bindables(definition).primary;
    if (command != null) return this.commandInstructions(request, syntax, owner, primary, definition.productHandle, command);
    const selection = selectTemplateAttributeValueSite({
      classificationKind: AttributeClassificationKind.CustomAttribute, resourceKind: definition.type, definition,
      rawValue: syntax.rawValue, target: syntax.target, hasBindingCommand: false,
      emptyValueBindingPolicy: TemplateAttributeEmptyValueBindingPolicy.BindPrimary,
    });
    if (selection?.siteKind !== TemplateValueSiteKind.MultiBindingValue) {
      return instructionSet([this.customAttributeValueInstruction(request, syntax, target, primary.definition.name)]);
    }

    // The receiver supplies bindables, commands and the DOM target. The captured value keeps its declaring source.
    const local = `runtime-rendering:${request.localKey}:spread-multi-binding:${syntax.productHandle}`;
    const captured = this.valueSitePublisher.publish(new TemplateValueSitePublicationRequest(
      local, null, this.world.expressionParser, this.source.provenanceHandle, selection.siteKind,
      syntax.rawValue, null, target.toReference(), syntax.attribute, syntax, null, null, null,
      this.expressionSourceAddressHandle(syntax), syntax.identityHandle, 'spread:multi-binding', null, null,
    ));
    const attribute = syntax.attribute.productHandle == null ? null
      : this.publication.readProductDetail(TemplateProductDetails.HtmlAttribute, syntax.attribute.productHandle);
    const result = new BindingCommandLoweringMaterializer(this.publication).lowerMultiBindingSite(
      local, this.source, this.world, this.compilerReads(),
      captured.site, attribute, owner, owner, definition,
    );
    const records = [...captured.records, ...result.records, ...result.claims.filter(claim => !result.records.includes(claim))];
    this.inlineBindings.push({ local, records, site: captured.site, result });
    this.compilerIssues.push(...result.issues);
    if (result.lowering.state === BindingCommandLoweringState.Invalid) {
      return TemplateCompilerSpreadCompileResult.invalid(request, result.issues[0]?.message ?? 'Invalid captured multi-binding.');
    }
    if (result.lowering.state !== BindingCommandLoweringState.Complete) {
      return TemplateCompilerSpreadCompileResult.open(request, 'Captured multi-binding lowering is incomplete.',
        result.openSeams.flatMap(seam => seam.reasonKinds));
    }
    this.stagedValueSites.push(captured.site, ...result.valueSites);
    this.stagedExpressionParses.push(...result.expressionParses);
    for (const instruction of result.instructions) this.registerInstructionDetail(request, instruction, syntax);
    return instructionSet(result.instructions);
  }

  private publishInlineBindingProducts(compiled: boolean): void {
    for (const { local, records, site, result } of this.inlineBindings) {
      // Rendering publishes committed parses and instructions. A refused spread still owns the
      // parser/command evidence that its attempted segments reference, without executing them.
      this.publication.publish(new KernelPublicationPlan(new KernelStoreBatch(records, local), [
        ...publishProductDetails(TemplateProductDetails.AttributeSyntax, result.attributeSyntaxes),
        ...publishProductDetails(TemplateProductDetails.MultiBindingSegment, result.segments),
        ...publishProductDetails(TemplateProductDetails.BindingCommandBuildInput, result.buildInputs),
        ...publishProductDetails(TemplateProductDetails.BindingCommandLowering, result.commandLowerings),
        ...publishProductDetails(TemplateProductDetails.MultiBindingLowering, [result.lowering]),
        ...(compiled ? [] : publishProductDetails(TemplateProductDetails.ValueSite, [site, ...result.valueSites])),
        ...(compiled ? [] : publishProductDetails(TemplateProductDetails.ExpressionParse, result.expressionParses)),
        ...(compiled ? [] : publishProductDetails(TemplateProductDetails.Instruction, result.instructions)),
      ]));
    }
  }

  private commandInstructions(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    owner: HtmlElementAttributeOwner,
    bindable: TemplateBindableReference | null,
    definitionProductHandle: ProductHandle | null,
    command: SpreadCommandMatch,
  ): SpreadCompileInstructionSet | TemplateCompilerSpreadCompileResult {
    if (command.handler == null) {
      return TemplateCompilerSpreadCompileResult.open(
        request,
        `TemplateCompiler.compileSpread reached binding command '${command.executable.name}' whose executable body is not modeled.`,
        [OpenSeamReasonKind.FeatureNotYetModeled],
      );
    }
    const context = new RuntimeSpreadCommandBuildContext(
      this.world,
      request,
      syntax,
      owner,
      command.executable,
      bindable,
      this,
    );
    const info = new BindingCommandBuildInfo(
      owner.reference,
      syntax.attribute,
      syntax,
      bindable?.definition ?? null,
      null,
      bindable?.reference.ownerDefinitionProductHandle ?? null,
      definitionProductHandle,
      syntax.sourceAddressHandle,
      this.expressionSourceAddressHandle(syntax),
    );
    let build: BindingCommandBuildResult;
    try {
      build = command.handler.build(info, context);
    } catch (error) {
      return TemplateCompilerSpreadCompileResult.open(
        request,
        error instanceof Error ? error.message : String(error),
        [OpenSeamReasonKind.FeatureNotYetModeled],
      );
    }
    if (build.state === BindingCommandLoweringState.Invalid) {
      this.publishBindingCommandIssue(request, syntax, build);
      return TemplateCompilerSpreadCompileResult.invalid(
        request,
        build.message ?? `TemplateCompiler.compileSpread rejected captured binding command '${syntax.command ?? '(unknown)'}'.`,
      );
    }
    if (build.state !== BindingCommandLoweringState.Complete) {
      return TemplateCompilerSpreadCompileResult.open(
        request,
        build.message ?? `TemplateCompiler.compileSpread could not lower captured binding command '${syntax.command ?? '(unknown)'}'.`,
        [OpenSeamReasonKind.FeatureNotYetModeled],
      );
    }
    for (const instruction of build.instructions) {
      this.registerInstructionDetail(request, instruction, syntax);
    }
    return instructionSet(build.instructions);
  }

  private bindableValueInstruction(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    targetNode: HtmlElement,
    targetProperty: string,
  ): TemplateInstruction {
    const parse = this.publishExpressionParse(request, syntax, targetNode, syntax.rawValue, 'Interpolation', null, null);
    if (parse.resultKind === ExpressionParseResultKind.InterpolationAbsent) {
      return this.createInstruction(request, syntax, TemplateInstructionKind.SetProperty, 'set-property',
        (allocation) => new SetPropertyInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          targetProperty,
          syntax.rawValue,
          syntax.sourceAddressHandle,
        ));
    }
    return this.createInstruction(request, syntax, TemplateInstructionKind.Interpolation, 'interpolation',
      (allocation) => new InterpolationInstruction(
        allocation.productHandle,
        allocation.identityHandle,
        targetNode.toReference(),
        syntax.attribute,
        targetProperty,
        [parse.productHandle],
        syntax.sourceAddressHandle,
      ));
  }

  private customAttributeValueInstruction(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    targetNode: HtmlElement,
    targetProperty: string,
  ): TemplateInstruction {
    const parse = this.publishExpressionParse(request, syntax, targetNode, syntax.rawValue, 'Interpolation', null, null);
    if (parse.resultKind === ExpressionParseResultKind.InterpolationAbsent) {
      return this.createInstruction(request, syntax, TemplateInstructionKind.SetProperty, 'custom-attribute-set-property',
        (allocation) => new SetPropertyInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          targetProperty,
          syntax.rawValue,
          syntax.sourceAddressHandle,
        ));
    }
    return this.createInstruction(request, syntax, TemplateInstructionKind.Interpolation, 'custom-attribute-interpolation',
      (allocation) => new InterpolationInstruction(
        allocation.productHandle,
        allocation.identityHandle,
        targetNode.toReference(),
        syntax.attribute,
        targetProperty,
        [parse.productHandle],
        syntax.sourceAddressHandle,
      ));
  }

  private plainAttributeInstruction(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    targetNode: HtmlElement,
  ): TemplateInstruction {
    const parse = this.publishExpressionParse(request, syntax, targetNode, syntax.rawValue, 'Interpolation', null, null);
    if (parse.resultKind !== ExpressionParseResultKind.InterpolationAbsent) {
      const mappedTarget = this.world.attributeMapper.map(targetNode, syntax.target) ?? camelCaseAttributeName(syntax.target);
      return this.createInstruction(request, syntax, TemplateInstructionKind.Interpolation, 'plain-attribute-interpolation',
        (allocation) => new InterpolationInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          mappedTarget,
          [parse.productHandle],
          syntax.sourceAddressHandle,
        ));
    }
    if (syntax.target === 'class') {
      return this.createInstruction(request, syntax, TemplateInstructionKind.SetClassAttribute, 'set-class-attribute',
        (allocation) => new SetClassAttributeInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          syntax.rawValue,
          syntax.sourceAddressHandle,
        ));
    }
    if (syntax.target === 'style') {
      return this.createInstruction(request, syntax, TemplateInstructionKind.SetStyleAttribute, 'set-style-attribute',
        (allocation) => new SetStyleAttributeInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          syntax.rawValue,
          syntax.sourceAddressHandle,
        ));
    }
    return this.createInstruction(request, syntax, TemplateInstructionKind.SetAttribute, 'set-attribute',
      (allocation) => new SetAttributeInstruction(
        allocation.productHandle,
        allocation.identityHandle,
        targetNode.toReference(),
        syntax.attribute,
        syntax.target,
        syntax.rawValue,
        syntax.sourceAddressHandle,
      ));
  }

  private wrapSpreadElementPropInstructions(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    targetNode: HtmlElement,
    innerInstructions: readonly TemplateInstruction[],
  ): SpreadCompileInstructionSet {
    const wrappers = innerInstructions.map((inner) =>
      this.createInstruction(request, syntax, TemplateInstructionKind.SpreadElementPropBinding, 'spread-element-prop',
        (allocation) => new SpreadElementPropBindingInstruction(
          allocation.productHandle,
          allocation.identityHandle,
          targetNode.toReference(),
          syntax.attribute,
          inner.productHandle,
          syntax.sourceAddressHandle,
        ))
    );
    return {
      rootInstructions: wrappers,
      createdInstructions: [...wrappers, ...innerInstructions],
    };
  }

  private publishSpreadTemplateControllerIssue(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    target: string,
    targetNode: HtmlElement,
  ): void {
    const compilerIssue = this.compilerIssuePublisher.publish(
      `${request.localKey}:issue:template-compiler:no-spread-template-controller:${syntax.productHandle}`,
      this.world.templateCompiler.identityHandle,
      this.source.provenanceHandle,
      TemplateCompilerIssuePhase.SpreadCompile,
      TemplateCompilerIssueKind.NoSpreadTemplateController,
      `TemplateCompiler.compileSpread cannot admit captured template controller "${target}" on "${targetNode.tagName}".`,
      TemplateCompilerFrameworkErrorCode.NoSpreadTemplateController,
      syntax.sourceAddressHandle,
    );
    this.records.push(...compilerIssue.records);
    this.compilerIssues.push(compilerIssue.issue);
    if (this.bindingOwner == null) return;
    const publication = this.bindingIssuePublisher.publish(
      `${request.localKey}:issue:no-spread-template-controller:${syntax.productHandle}`,
      this.bindingOwner.toReference(),
      this.bindingOwner.identityHandle,
      this.source.provenanceHandle,
      RuntimeBindingIssuePhase.SpreadChildAdmission,
      RuntimeBindingIssueKind.SpreadTemplateControllerUnsupported,
      `SpreadBinding.addChild cannot admit captured template controller "${target}" on "${targetNode.tagName}".`,
      RuntimeHtmlBindingFrameworkErrorCode.NoSpreadTemplateController,
      syntax.sourceAddressHandle,
    );
    this.records.push(...publication.records);
    this.bindingIssues.push(publication.issue);
  }

  private publishBindingCommandIssue(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    result: BindingCommandBuildResult,
    sourceAddress = syntax.sourceAddressHandle,
  ): void {
    if (result.message == null) {
      return;
    }
    const publication = this.compilerIssuePublisher.publish(
      `${request.localKey}:issue:binding-command:${syntax.productHandle}`,
      this.world.templateCompiler.identityHandle,
      this.source.provenanceHandle,
      TemplateCompilerIssuePhase.SpreadCompile,
      result.issueKind ?? TemplateCompilerIssueKind.BindingCommandBuildInvalid,
      result.message,
      result.frameworkErrorCode,
      sourceAddress,
    );
    this.records.push(...publication.records);
    this.compilerIssues.push(publication.issue);
  }

  allocateInstruction(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    kind: TemplateInstructionKind,
    local: string,
  ): BindingCommandInstructionAllocation {
    const instructionLocal = `runtime-rendering:${request.localKey}:spread-compile:instruction:${this.instructionIndex++}:${local}:${syntax.productHandle}`;
    const allocation = new BindingCommandInstructionAllocation(
      this.store.handles.product(instructionLocal),
      this.store.handles.identity(instructionLocal),
    );
    this.stagedRecords.push(
      new InstructionIdentity(
        allocation.identityHandle,
        request.origin.instruction.identityHandle,
        instructionKindKeyFor(kind),
      ),
      new MaterializedProduct(
        allocation.productHandle,
        KernelVocabulary.Instruction.Instruction.key,
        allocation.identityHandle,
        syntax.sourceAddressHandle,
        this.source.provenanceHandle,
      ),
    );
    return allocation;
  }

  createInstruction<TInstruction extends TemplateInstruction>(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    kind: TemplateInstructionKind,
    local: string,
    factory: (allocation: BindingCommandInstructionAllocation) => TInstruction,
  ): TInstruction {
    const instruction = factory(this.allocateInstruction(request, syntax, kind, local));
    this.registerInstructionDetail(request, instruction, syntax);
    return instruction;
  }

  publishExpressionParse(
    request: TemplateCompilerSpreadCompileRequest,
    syntax: AttributeSyntax,
    targetNode: HtmlElement,
    expression: string,
    entryFamily: ExpressionType,
    command: BindingCommandExecutable | null,
    bindable: TemplateBindableReference | null,
  ): TemplateExpressionParse {
    const siteLocal = `runtime-rendering:${request.localKey}:spread-compile:value-site:${this.expressionIndex++}:${syntax.productHandle}`;
    const parseLocal = `${siteLocal}:expression-parse`;
    const publication = this.valueSitePublisher.publish(new TemplateValueSitePublicationRequest(
      siteLocal,
      parseLocal,
      this.world.expressionParser,
      this.source.provenanceHandle,
      TemplateValueSiteKind.CapturedValue,
      expression,
      entryFamily,
      targetNode.toReference(),
      syntax.attribute,
      syntax,
      null,
      command?.toReference() ?? null,
      bindable,
      this.expressionSourceAddressHandle(syntax),
      syntax.identityHandle,
      `spread:${entryFamily}`,
      null,
      (result) => `spread:${result.kind}`,
    ));
    if (publication.parse == null) {
      throw new Error('Spread-compiled expression parsing must publish an expression parse.');
    }
    this.stagedRecords.push(...publication.records);
    this.stagedValueSites.push(publication.site);
    this.stagedExpressionParses.push(publication.parse);
    return publication.parse;
  }

  private registerInstructionDetail(
    request: TemplateCompilerSpreadCompileRequest,
    instruction: TemplateInstruction,
    syntax: AttributeSyntax,
  ): void {
    if (
      !this.dynamicInstructions.some((candidate) => candidate.productHandle === instruction.productHandle)
      && !this.stagedInstructions.some((candidate) => candidate.productHandle === instruction.productHandle)
    ) {
      this.stagedInstructions.push(instruction);
      this.stagedRecords.push(new SemanticClaim(
        this.store.handles.claim(`${request.localKey}:spread-compile:instruction-origin:${instruction.productHandle}:${syntax.productHandle}`),
        instruction.productHandle,
        KernelVocabulary.Instruction.DynamicInstructionOriginatesFromCapturedAttributeSyntax.key,
        syntax.productHandle,
        this.source.provenanceHandle,
      ));
      this.stagedRecords.push(new SemanticClaim(
        this.store.handles.claim(`${request.localKey}:spread-compile:instruction-context-instruction:${instruction.productHandle}:${this.capturedAttributeContextInstructionProductHandle}`),
        instruction.productHandle,
        KernelVocabulary.Instruction.DynamicInstructionUsesCapturedAttributeContextInstruction.key,
        this.capturedAttributeContextInstructionProductHandle,
        this.source.provenanceHandle,
      ));
      this.stagedRecords.push(new SemanticClaim(
        this.store.handles.claim(`${request.localKey}:spread-compile:instruction-context-controller:${instruction.productHandle}:${this.capturedAttributeContextControllerProductHandle}`),
        instruction.productHandle,
        KernelVocabulary.Instruction.DynamicInstructionUsesCapturedAttributeContextController.key,
        this.capturedAttributeContextControllerProductHandle,
        this.source.provenanceHandle,
      ));
    }
  }

  private commitStagedOutputs(): void {
    this.records.push(...this.stagedRecords);
    this.dynamicInstructions.push(...this.stagedInstructions);
    this.dynamicValueSites.push(...this.stagedValueSites);
    this.dynamicExpressionParses.push(...this.stagedExpressionParses);
  }

  private expressionSourceAddressHandle(syntax: AttributeSyntax) {
    const attribute = syntax.attribute.productHandle == null
      ? null
      : this.publication.readProductDetail(TemplateProductDetails.HtmlAttribute, syntax.attribute.productHandle);
    return attribute instanceof HtmlAttribute
      ? attribute.valueAddressHandle ?? attribute.sourceAddressHandle
      : syntax.sourceAddressHandle;
  }

  private commandMatch(syntax: AttributeSyntax): SpreadCommandMatch | null {
    if (syntax.command == null) {
      return null;
    }
    const executable = this.world.bindingCommandResolver.get(syntax.command);
    if (executable == null) {
      return null;
    }
    const command = this.world.bindingCommands.find((candidate) =>
      candidate.executable.productHandle === executable.productHandle
    ) ?? null;
    return command == null ? null : { executable, handler: command.handler };
  }

  private compilerReads(): TemplateCompilerReadView {
    const projection = this.compilerReadProjection;
    const authority = TemplateCompilerWorldAuthority.fixed(this.world);
    if (this.bindingOwner == null) return new TemplateCompilerReadView(projection, authority);
    // The active render owns its child containers, but publishes their records only after every
    // spread has returned. Include their actual materializations (including any open seams) in
    // this invocation's read snapshot; do not infer closure from the static requestor world.
    const local = this.records.filter(record => record.kind === 'materialization-record');
    return new TemplateCompilerReadView({
      readProjectionRevision: () => projection.readProjectionRevision(),
      readProductDetail: (slot, handle) => projection.readProductDetail(slot, handle),
      readOpenSeam: handle => {
        const record = this.records.find(entry => entry.handle === handle);
        return record?.kind === 'open-seam' ? record : projection.readOpenSeam?.(handle) ?? null;
      },
      readMaterializationsByOwner: owner => [
        ...projection.readMaterializationsByOwner(owner),
        ...local.filter(record => record.ownerHandle === owner),
      ],
    }, authority);
  }

  private targetNode(request: TemplateCompilerSpreadCompileRequest): HtmlElement | null {
    if (request.origin.kind === 'composition-host') return request.origin.target;
    const productHandle = request.origin.target.htmlNode?.productHandle ?? null;
    if (productHandle == null) {
      return null;
    }
    const node = this.publication.readProductDetail(TemplateProductDetails.HtmlNode, productHandle);
    return node instanceof HtmlElement ? node : null;
  }

  private targetDefinition(
    request: TemplateCompilerSpreadCompileRequest,
    owner: HtmlElementAttributeOwner,
  ): CustomElementDefinition | null {
    if (request.targetDefinitionProductHandle != null) {
      const definition = this.publication.readProductDetail(
        ResourceProductDetails.Definition,
        request.targetDefinitionProductHandle,
      );
      return definition instanceof CustomElementDefinition ? definition : null;
    }
    const resource = this.world.resourceResolver.el(
      templateElementLookupNameFromAttributes(owner.tagName, owner.attributes, owner.namespace),
    );
    const definition = readVisibleTemplateResourceDefinition(this.publication, resource);
    return definition instanceof CustomElementDefinition ? definition : null;
  }

}

/** Rehydrate the receiving element's complete attribute surface before inferring or validating spread modes. */
export function readSpreadAttributeOwner(store: ProductDetailReadView, targetNode: HtmlElement): HtmlElementAttributeOwner | null {
  const attributes: HtmlAttribute[] = [];
  for (const reference of targetNode.attributes) {
    const attribute = reference.productHandle == null ? null
      : store.readProductDetail(TemplateProductDetails.HtmlAttribute, reference.productHandle);
    if (attribute == null) return null;
    attributes.push(attribute);
  }
  return new HtmlElementAttributeOwner(targetNode, targetNode.toReference(), attributes);
}

interface SpreadCommandMatch {
  readonly executable: BindingCommandExecutable;
  readonly handler: CompilerBindingCommandResource['handler'];
}

interface SpreadCompileInstructionSet {
  readonly rootInstructions: readonly TemplateInstruction[];
  readonly createdInstructions: readonly TemplateInstruction[];
}

function instructionSet(instructions: readonly TemplateInstruction[]): SpreadCompileInstructionSet {
  return { rootInstructions: instructions, createdInstructions: instructions };
}

class RuntimeSpreadCommandBuildContext implements BindingCommandBuildContext {
  constructor(
    private readonly world: TemplateCompilerWorldEmission,
    private readonly request: TemplateCompilerSpreadCompileRequest,
    private readonly syntax: AttributeSyntax,
    private readonly owner: HtmlElementAttributeOwner,
    private readonly command: BindingCommandExecutable,
    private readonly bindable: TemplateBindableReference | null,
    private readonly host: RuntimeTemplateCompilerSpreadCompileHost,
  ) {}

  allocateInstruction(
    kind: TemplateInstructionKind,
    _info: BindingCommandBuildInfo,
    local: string,
  ): BindingCommandInstructionAllocation {
    return this.host.allocateInstruction(this.request, this.syntax, kind, local);
  }

  parsePropertyExpression(expression: string, _info: BindingCommandBuildInfo, _sourceSpan: SourceSpan | null): ProductHandle | null {
    return this.host.publishExpressionParse(this.request, this.syntax, this.owner.element, expression, 'IsProperty', this.command, this.bindable).productHandle;
  }

  parseFunctionExpression(expression: string, _info: BindingCommandBuildInfo): ProductHandle | null {
    return this.host.publishExpressionParse(this.request, this.syntax, this.owner.element, expression, 'IsFunction', this.command, this.bindable).productHandle;
  }

  parseIteratorExpression(expression: string, _info: BindingCommandBuildInfo): BindingCommandIteratorParse {
    const parse = this.host.publishExpressionParse(this.request, this.syntax, this.owner.element, expression, 'IsIterator', this.command, this.bindable);
    return new BindingCommandIteratorParse(parse.productHandle, [], [], null, null);
  }

  parseAttributeSyntax(_rawName: string, _rawValue: string, _info: BindingCommandBuildInfo): BindingCommandTailSyntax | null {
    return null;
  }

  mapAttribute(_node: HtmlNodeReference, attr: string): string | null {
    return this.world.attributeMapper.map(this.owner, attr);
  }

  isTwoWay(_node: HtmlNodeReference, attr: string): boolean | null {
    return this.world.attributeMapper.isTwoWay(
      this.owner,
      attr,
      this.world.callableBindings,
    );
  }
}
