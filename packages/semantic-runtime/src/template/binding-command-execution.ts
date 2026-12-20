import { auLink } from '../kernel/au-link.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
} from '../kernel/handles.js';
import type { FieldProvenance } from '../kernel/provenance.js';
import type { BindableDefinition } from '../resources/bindable-definition.js';
import type { ResourceTargetReference } from '../resources/resource-reference.js';
import { ResourceDefinitionKind, runtimeResourceKeyForKind } from '../resources/resource-kind.js';
import type { SourceSpan } from '../expression/source-span.js';
import type { BindingIdentifierOrPattern } from '../expression/ast.js';
import {
  ExpressionParseResultKind,
  type IteratorParseResult,
} from '../expression/parse-result-algebra.js';
import { visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import { admitRepeatObjectBindingPattern } from '../expression/repeat-object-binding-pattern.js';
import { frameworkRuleEnabled, type SemanticFrameworkRule } from '../framework/versions.js';
import type {
  AttributePatternExecutionResult,
} from './attribute-syntax.js';
import type { HtmlAttributeReference, HtmlNodeReference } from './html-ir.js';
import type { TemplateValueSiteReference } from './value-site.js';
import type {
  TemplateInstruction,
  TemplateInstructionKind,
} from './instruction-ir.js';
import { BindingCommandExecutableReference } from './binding-command-reference.js';
import {
  TemplateCompilerServiceKind,
  TemplateCompilerServiceReference,
  type TemplateBindableReference,
} from './compiler-world-reference.js';
import type {
  TemplateCompilerIssueKind,
} from './compiler-issue.js';

export const enum BindingCommandExecutionKind {
  /** Runtime built-in command whose build behavior can be modeled directly. */
  BuiltIn = 'built-in',
  /** Future user-defined command with a known target; not dynamically executed by the current compiler world. */
  Custom = 'custom',
  /** Command exists but its build behavior must remain as an open execution seam. */
  Opaque = 'opaque',
  /** Command lookup or definition is unresolved. */
  Open = 'open',
}

export const enum BindingCommandBuildInputKind {
  /** Plain attribute command info, corresponding to runtime IPlainAttrCommandInfo. */
  PlainAttribute = 'plain-attribute',
  /** Bindable command info, corresponding to runtime IBindableCommandInfo. */
  Bindable = 'bindable',
  /** Command info shape remains open because classification or lookup is incomplete. */
  Open = 'open',
}

export const enum BindingCommandLoweringState {
  /** Command build produced the expected instruction products. */
  Complete = 'complete',
  /** Command build produced useful products while leaving visible open seams. */
  Partial = 'partial',
  /** Command build could not run because a required input was open. */
  Open = 'open',
  /** Command build determined that the syntax/input combination is invalid. */
  Invalid = 'invalid',
}

export type BindingCommandExecutableField =
  | 'definition'
  | 'target'
  | 'name'
  | 'aliases'
  | 'key'
  | 'ignoreAttr'
  | 'executionKind'
  | 'source';

export type BindingCommandResolverField =
  | 'commands'
  | 'source';

export type BindingCommandBuildInputField =
  | 'inputKind'
  | 'attribute'
  | 'syntax'
  | 'expressionSite'
  | 'bindable'
  | 'definition'
  | 'node'
  | 'source';

export type BindingCommandLoweringField =
  | 'command'
  | 'input'
  | 'state'
  | 'frameworkErrorCode'
  | 'instructions'
  | 'source';

export type MultiBindingSegmentField =
  | 'site'
  | 'attribute'
  | 'syntax'
  | 'bindable'
  | 'command'
  | 'rawName'
  | 'rawValue'
  | 'source';

export type MultiBindingLoweringField =
  | 'site'
  | 'state'
  | 'segments'
  | 'instructions'
  | 'source';

export class BindingCommandInstructionAllocation {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
  ) {}
}

export class BindingCommandIteratorParse {
  constructor(
    readonly expressionProductHandle: ProductHandle | null,
    readonly localNames: readonly string[],
    /** Object-pattern source keys aligned with `localNames`; empty for non-object declarations. */
    readonly objectBindingSourceKeys: readonly (string | number)[],
    readonly rawTailText: string | null,
    readonly tailSpan: SourceSpan | null,
  ) {}
}

/**
 * Attribute-like syntax parsed inside a command-owned secondary grammar.
 *
 * Runtime `for` command uses `IAttributeParser.parse` for iterator tail entries,
 * but those entries are not authored HTML attributes and should not become
 * ordinary AttrSyntax products until a real materializer needs that visibility.
 */
export class BindingCommandTailSyntax {
  constructor(
    readonly rawName: string,
    readonly rawValue: string,
    readonly target: string,
    readonly command: string | null,
    readonly parts: readonly string[],
  ) {}
}

/**
 * Minimum syntax view consumed by framework binding-command implementations.
 *
 * Authored `AttributeSyntax` products satisfy this interface, but live compiler
 * execution can supply an occurrence-owned carrier without first publishing an
 * authored syntax product.
 */
export interface BindingCommandSyntax {
  readonly rawValue: string;
  readonly target: string;
  readonly targetSourceAddressHandle: AddressHandle | null;
  readonly commandSourceAddressHandle: AddressHandle | null;
  readonly parts: readonly string[];
  readonly patternParts: readonly {
    readonly partIndex: number;
    readonly executionPartIndex: number;
    readonly sourceAddressHandle: AddressHandle;
  }[];
  readonly sourceAddressHandle: AddressHandle | null;
}

/**
 * Runtime-shaped build info for executing a binding command model.
 *
 * The durable product below keeps normalized handles. This object is the
 * hydrated method input, corresponding to runtime ICommandBuildInfo.
 */
export class BindingCommandBuildInfo {
  constructor(
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly syntax: BindingCommandSyntax,
    readonly bindable: BindableDefinition | null,
    readonly buildInputProductHandle: ProductHandle | null,
    readonly bindableOwnerProductHandle: ProductHandle | null,
    readonly definitionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    /** Source address for the authored expression value submitted to the command parser entry point. */
    readonly expressionSourceAddressHandle: AddressHandle | null = sourceAddressHandle,
  ) {}
}

/** Shared framework instruction-source fallback used by productful and reached command execution. */
export function bindingCommandInstructionSource(info: BindingCommandBuildInfo): AddressHandle | null {
  return info.sourceAddressHandle ?? info.syntax.sourceAddressHandle ?? info.attribute.addressHandle;
}

/** Project one attribute-parser execution into the secondary syntax shape binding commands consume. */
export function bindingCommandTailSyntaxFromExecution(
  execution: AttributePatternExecutionResult,
): BindingCommandTailSyntax {
  return new BindingCommandTailSyntax(
    execution.rawName,
    execution.rawValue,
    execution.target,
    execution.command,
    execution.parts,
  );
}

/**
 * Project one iterator parser result into the runtime-shaped command parse.
 * Both product publication and product-free live execution use this law.
 */
export function bindingCommandIteratorParse(
  expressionProductHandle: ProductHandle | null,
  result: IteratorParseResult,
  rules?: readonly SemanticFrameworkRule[],
): BindingCommandIteratorParse {
  const declaration = result.kind === ExpressionParseResultKind.IteratorSuccess ? result.ast.declaration : null;
  // An ObjectBindingPattern AST exists even in RC.0/1. It is not ObjectDestructuring,
  // and those Repeat implementations neither assign its properties nor create locals.
  const projection = declaration?.$kind === 'ObjectBindingPattern'
    && frameworkRuleEnabled(rules, 'repeat-object-reactivity', true)
    ? admitRepeatObjectBindingPattern(declaration)
    : null;
  const noArrayAssignment = declaration?.$kind === 'ArrayBindingPattern' && declaration.unspacedOf === 'array-binding';
  const localNames = declaration == null || noArrayAssignment ? []
    : declaration.$kind === 'ObjectBindingPattern' ? projection?.admitted ? projection.localNames : []
    : bindingNames(declaration);
  return new BindingCommandIteratorParse(
    expressionProductHandle,
    localNames,
    projection?.admitted ? projection.sourceKeys : [],
    iteratorRawTailText(result),
    iteratorTailSpan(result),
  );
}

function bindingNames(pattern: BindingIdentifierOrPattern): readonly string[] {
  const names: string[] = [];
  visitExpressionAstNodes(pattern, (expression) => {
    if (expression.$kind === 'BindingIdentifier') {
      names.push(expression.name.name);
    }
  });
  return names;
}

function iteratorRawTailText(result: IteratorParseResult): string | null {
  switch (result.kind) {
    case ExpressionParseResultKind.IteratorSuccess:
    case ExpressionParseResultKind.IteratorDegradedPublication:
    case ExpressionParseResultKind.IteratorFrontierPublication:
      return result.trailingSplit?.rawTailText ?? null;
    case ExpressionParseResultKind.CompleteInputParseError:
      return null;
  }
}

function iteratorTailSpan(result: IteratorParseResult): SourceSpan | null {
  switch (result.kind) {
    case ExpressionParseResultKind.IteratorSuccess:
    case ExpressionParseResultKind.IteratorDegradedPublication:
    case ExpressionParseResultKind.IteratorFrontierPublication:
      return result.trailingSplit?.tailSpan ?? null;
    case ExpressionParseResultKind.CompleteInputParseError:
      return null;
  }
}

export interface BindingCommandBuildContext {
  allocateInstruction(
    kind: TemplateInstructionKind,
    info: BindingCommandBuildInfo,
    local: string,
  ): BindingCommandInstructionAllocation;

  parsePropertyExpression(
    expression: string,
    info: BindingCommandBuildInfo,
    sourceSpan: SourceSpan | null,
  ): ProductHandle | null;

  parseFunctionExpression(
    expression: string,
    info: BindingCommandBuildInfo,
  ): ProductHandle | null;

  parseIteratorExpression(
    expression: string,
    info: BindingCommandBuildInfo,
  ): BindingCommandIteratorParse;

  parseAttributeSyntax(
    rawName: string,
    rawValue: string,
    info: BindingCommandBuildInfo,
  ): BindingCommandTailSyntax | null;

  mapAttribute(
    node: HtmlNodeReference,
    attr: string,
  ): string | null;

  isTwoWay(
    node: HtmlNodeReference,
    attr: string,
  ): boolean | null;
}

export class BindingCommandBuildResult {
  constructor(
    readonly state: BindingCommandLoweringState,
    readonly instructions: readonly TemplateInstruction[],
    readonly message: string | null = null,
    readonly frameworkErrorCode: string | null = null,
    readonly issueKind: TemplateCompilerIssueKind | null = null,
  ) {}

  static complete(instructions: readonly TemplateInstruction[]): BindingCommandBuildResult {
    return new BindingCommandBuildResult(BindingCommandLoweringState.Complete, instructions);
  }

  static invalid(
    message: string,
    frameworkErrorCode: string | null = null,
    issueKind: TemplateCompilerIssueKind | null = null,
  ): BindingCommandBuildResult {
    return new BindingCommandBuildResult(BindingCommandLoweringState.Invalid, [], message, frameworkErrorCode, issueKind);
  }

  static open(message: string): BindingCommandBuildResult {
    return new BindingCommandBuildResult(BindingCommandLoweringState.Open, [], message);
  }
}

/** Runtime BindingCommandInstance model used by lowering. */
@auLink('template-compiler:BindingCommandInstance')
export class BindingCommandExecutable {
  constructor(
    /** Product handle for the materialized-product envelope that represents this command executable. */
    readonly productHandle: ProductHandle,
    /** Identity for this command executable model. */
    readonly identityHandle: IdentityHandle,
    /** Definition product that registered the command. */
    readonly definitionProductHandle: ProductHandle | null,
    /** Type, object, or function target that implements the command. */
    readonly target: ResourceTargetReference | null,
    /** Runtime command name. */
    readonly name: string,
    /** Runtime aliases accepted by lookup. */
    readonly aliases: readonly string[],
    /** Runtime DI/resource key for this command. */
    readonly key: string,
    /** Mirrors built-in command behavior that tells the template compiler whether to keep the source attr. */
    readonly ignoreAttr: boolean | null,
    /** How much of command execution is known to this substrate. */
    readonly executionKind: BindingCommandExecutionKind,
    /** Source address for the command definition or registration. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<BindingCommandExecutableField>[] = [],
  ) {}

  toReference(): BindingCommandExecutableReference {
    return new BindingCommandExecutableReference(this.productHandle, this.identityHandle, this.name, this.key);
  }
}

/** Runtime IBindingCommandResolver model for one compiler world/container. */
@auLink('template-compiler:IBindingCommandResolver')
export class BindingCommandResolverService {
  constructor(
    /** Product handle for the materialized-product envelope that represents this resolver service. */
    readonly productHandle: ProductHandle,
    /** Identity for this resolver service model. */
    readonly identityHandle: IdentityHandle,
    /** Binding commands visible to this resolver service. */
    readonly commands: readonly BindingCommandExecutable[],
    /** Source address for the resolver service registration or lookup. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<BindingCommandResolverField>[] = [],
    readonly selectedByKey: ReadonlyMap<string, BindingCommandExecutable | null>,
    /** A custom parser/resolver need not provide the framework's optional command lookup. */
    readonly customListenerResolution = false,
  ) {}

  /** Product handles for commands visible through this resolver service. */
  get commandProductHandles(): readonly ProductHandle[] {
    return this.commands.map((command) => command.productHandle);
  }

  /** Runtime `IBindingCommandResolver.get(container, name)` shape for this container-scoped service. */
  get(commandName: string): BindingCommandExecutable | null {
    const key = runtimeResourceKeyForKind(ResourceDefinitionKind.BindingCommand, commandName)!;
    return this.selectedByKey.get(key) ?? null;
  }

  /** A blocked or unresolved registration is not proof of absence. */
  hasRegistration(commandName: string): boolean {
    return this.selectedByKey.has(runtimeResourceKeyForKind(ResourceDefinitionKind.BindingCommand, commandName)!);
  }

  toReference(): TemplateCompilerServiceReference {
    return new TemplateCompilerServiceReference(
      TemplateCompilerServiceKind.BindingCommandResolver,
      this.productHandle,
      this.identityHandle,
      this.sourceAddressHandle,
    );
  }
}

/** Runtime ICommandBuildInfo model, before a binding command builds instructions. */
@auLink('template-compiler:ICommandBuildInfo')
export class BindingCommandBuildInput {
  constructor(
    /** Product handle for the materialized-product envelope that represents this build input. */
    readonly productHandle: ProductHandle,
    /** Identity for this build input model. */
    readonly identityHandle: IdentityHandle,
    /** Runtime command info lane. */
    readonly inputKind: BindingCommandBuildInputKind,
    /** Element/node that owns the command input. */
    readonly node: HtmlNodeReference,
    /** Authored HTML attribute that produced the command input. */
    readonly attribute: HtmlAttributeReference,
    /** Parsed attribute syntax product, when available. */
    readonly syntaxProductHandle: ProductHandle | null,
    /** Owning definition product for the selected bindable, when the bindable is source-backed. */
    readonly bindableOwnerProductHandle: ProductHandle | null,
    /** Resource or element definition product relevant to the command input, when known. */
    readonly definitionProductHandle: ProductHandle | null,
    /** Source address for the command input site. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<BindingCommandBuildInputField>[] = [],
  ) {}
}

/**
 * Result of running, emulating, or preserving a binding command build.
 *
 * The executable can be opaque while the build input remains precise. That gives diagnostics and AI explanation a
 * concrete place to show "we reached this command but did not execute its custom build body".
 */
export class BindingCommandLowering {
  constructor(
    /** Product handle for the materialized-product envelope that represents this lowering. */
    readonly productHandle: ProductHandle,
    /** Identity for this lowering product. */
    readonly identityHandle: IdentityHandle,
    /** Command executable selected for this lowering. */
    readonly command: BindingCommandExecutableReference,
    /** Product handle for the command build input. */
    readonly inputProductHandle: ProductHandle,
    /** Lowering outcome. */
    readonly state: BindingCommandLoweringState,
    /** Command-owned invalid/open summary, when the build did not close. */
    readonly message: string | null,
    /** Exact Aurelia framework error code when this lowering models a framework compiler failure. */
    readonly frameworkErrorCode: string | null,
    /** Instruction products produced by the command build. */
    readonly instructionProductHandles: readonly ProductHandle[],
    /** Source address for the command lowering site. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<BindingCommandLoweringField>[] = [],
  ) {}
}

/** One custom-attribute inline multi-binding segment before instruction assembly. */
export class MultiBindingSegment {
  constructor(
    /** Product handle for the materialized-product envelope that represents this segment. */
    readonly productHandle: ProductHandle,
    /** Identity for this multi-binding segment. */
    readonly identityHandle: IdentityHandle,
    /** Original custom-attribute value site that was split into segments. */
    readonly site: TemplateValueSiteReference,
    /** Authored HTML attribute whose value contains the segment. */
    readonly attribute: HtmlAttributeReference,
    /** Secondary AttrSyntax product produced from the segment name/value pair. */
    readonly syntaxProductHandle: ProductHandle,
    /** Selected bindable for this segment. */
    readonly bindable: TemplateBindableReference | null,
    /** Selected binding command for this segment, when the segment name used command syntax. */
    readonly command: BindingCommandExecutableReference | null,
    /** Segment index in authored order. */
    readonly segmentIndex: number,
    /** Raw segment name before the colon. */
    readonly rawName: string,
    /** Raw segment value after the colon. */
    readonly rawValue: string,
    /** Source address for the parsed target inside the segment name. */
    readonly targetSourceAddressHandle: AddressHandle | null,
    /** Source address for the segment value. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<MultiBindingSegmentField>[] = [],
  ) {}
}

/** Result of lowering one inline multi-binding custom-attribute value. */
export class MultiBindingLowering {
  constructor(
    /** Product handle for the materialized-product envelope that represents this lowering. */
    readonly productHandle: ProductHandle,
    /** Identity for this multi-binding lowering. */
    readonly identityHandle: IdentityHandle,
    /** Original custom-attribute value site that was split and lowered. */
    readonly site: TemplateValueSiteReference,
    /** Lowering outcome for the whole multi-binding value. */
    readonly state: BindingCommandLoweringState,
    /** Segment products in authored order. */
    readonly segmentProductHandles: readonly ProductHandle[],
    /**
     * Instruction products committed by the aggregate. Empty unless every reached source segment completed exactly;
     * command-local lowerings may still retain staged prefix evidence when a later segment terminates the aggregate.
     */
    readonly instructionProductHandles: readonly ProductHandle[],
    /** Source address for the authored custom-attribute value. */
    readonly sourceAddressHandle: AddressHandle | null,
    /** Field-level provenance for source facts that matter to explanation or ambiguity. */
    readonly fieldProvenance: readonly FieldProvenance<MultiBindingLoweringField>[] = [],
  ) {}
}
