import { frameworkRuleEnabled } from '../framework/versions.js';
import type { TemplateCompilerWorldEmission } from './compiler-world-materializer.js';
import type { InterpolationSuccess } from '../expression/parse-result-algebra.js';
import { ExpressionParseResultKind, type ExpressionParseResult } from '../expression/parse-result-algebra.js';
import type { SourceSpan } from '../expression/source-span.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
} from '../kernel/handles.js';
import type { HtmlNodeReference } from './html-ir.js';
import {
  InterpolationInstruction,
  TextBindingInstruction,
} from './instruction-ir.js';
import { runtimeNodeName, type HtmlRuntimeNamespace } from './runtime-dom-name.js';

const textInstructionStagingAuthority = {};

/** Match the compiler's DOM nodeName test *after* resolving as-element. SVG title is not RCDATA. */
export function targetsNativeTextContent(
  world: Pick<TemplateCompilerWorldEmission, 'frameworkRules' | 'compilerTarget'>,
  element: { readonly tagName: string; readonly namespace: HtmlRuntimeNamespace },
  isCustomElement: boolean,
): boolean {
  if (isCustomElement || !frameworkRuleEnabled(world.frameworkRules, 'native-text', world.compilerTarget === 'post-rc2-preview')) {
    return false;
  }
  const name = runtimeNodeName(element.tagName, element.namespace);
  return name === 'TEXTAREA' || name === 'TITLE';
}

/** Exact caller-owned source range for one parser-owned interpolation hole. */
export class TemplateCompilerTextHoleSourceRange {
  constructor(
    readonly expressionChainIndex: number,
    readonly expressionSpan: SourceSpan,
    readonly carrierSourceAddressHandle: AddressHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Stable occurrence/hole allocation request made by the shared text instruction law. */
export class TemplateCompilerTextInstructionAllocationRequest {
  constructor(
    readonly siteKey: string,
    readonly occurrenceKey: string,
    readonly expressionChainIndex: number,
    readonly source: TemplateCompilerTextHoleSourceRange,
  ) {}
}

export class TemplateCompilerTextInstructionAllocation {
  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly instructionLocal: string,
  ) {}
}

/** Caller-owned handle/publication boundary for one text-binding instruction. */
export interface TemplateCompilerTextInstructionStagingAuthority {
  create(
    request: TemplateCompilerTextInstructionAllocationRequest,
    factory: (allocation: TemplateCompilerTextInstructionAllocation) => TextBindingInstruction,
  ): TextBindingInstruction;
}

export class TemplateCompilerTextInstructionStagingRequest {
  constructor(
    readonly authority: TemplateCompilerTextInstructionStagingAuthority,
    readonly siteKey: string,
    readonly occurrenceKey: string,
    readonly node: HtmlNodeReference,
    readonly expressionProductHandle: ProductHandle,
    readonly parseResult: ExpressionParseResult,
    readonly sources: readonly TemplateCompilerTextHoleSourceRange[],
  ) {}
}

/** One parser-owned hole and its exact staged instruction. */
export class TemplateCompilerTextInstructionHole {
  constructor(
    readonly expressionChainIndex: number,
    readonly expressionSpan: SourceSpan,
    readonly source: TemplateCompilerTextHoleSourceRange,
    readonly instruction: TextBindingInstruction,
  ) {}
}

/** One reached interpolation: either one text-binding row per hole, or a single native element instruction. */
export class TemplateCompilerTextInstructionStaging<
  TInstruction extends TextBindingInstruction | InterpolationInstruction = TextBindingInstruction,
> {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly siteKey: string,
    readonly occurrenceKey: string,
    readonly node: HtmlNodeReference,
    readonly expressionProductHandle: ProductHandle,
    readonly parseResult: InterpolationSuccess,
    readonly sources: readonly TemplateCompilerTextHoleSourceRange[],
    readonly holes: readonly TemplateCompilerTextInstructionHole[],
    readonly instructions: readonly TInstruction[],
  ) {
    if (authority !== textInstructionStagingAuthority || sources.length !== parseResult.ast.expressions.length
      || sources.length === 0 || (this.textContentInstruction == null
        ? holes.length !== sources.length || instructions.length !== holes.length
        : holes.length !== 0 || instructions.length !== 1)) {
      throw new Error('Text instruction staging requires module-owned non-empty interpolation-hole authority.');
    }
    this.#authority = authority;
  }

  get textContentInstruction(): InterpolationInstruction | null {
    const first = this.instructions[0];
    return first instanceof InterpolationInstruction ? first : null;
  }

  isModuleConstructed(): boolean {
    return this.#authority === textInstructionStagingAuthority;
  }
}

export type TemplateCompilerTextTargetStaging =
  TemplateCompilerTextInstructionStaging<TextBindingInstruction | InterpolationInstruction>;

export function createNativeTextContentInstruction(
  allocation: { readonly productHandle: ProductHandle; readonly identityHandle: IdentityHandle },
  element: HtmlNodeReference,
  expression: ProductHandle,
  sources: readonly TemplateCompilerTextHoleSourceRange[],
): InterpolationInstruction {
  return new InterpolationInstruction(
    allocation.productHandle, allocation.identityHandle, element, null, 'textContent', [expression],
    sources[0]!.carrierSourceAddressHandle, [], sources.map(source => source.sourceAddressHandle),
  );
}

/**
 * Stage native content once on the parent or one text-binding instruction per completed interpolation hole.
 *
 * Static, absent, companion, and invalid parser results deliberately allocate nothing. Their distinct downstream
 * postures remain owned by the caller rather than being compressed into an open instruction here.
 */
export function stageTemplateCompilerTextInstructions(
  request: TemplateCompilerTextInstructionStagingRequest,
): TemplateCompilerTextInstructionStaging | null;
// eslint-disable-next-line no-redeclare -- TypeScript overload: native targets have one interpolation, not text rows.
export function stageTemplateCompilerTextInstructions(
  request: TemplateCompilerTextInstructionStagingRequest,
  nativeInstruction: InterpolationInstruction,
): TemplateCompilerTextInstructionStaging<InterpolationInstruction> | null;
// eslint-disable-next-line no-redeclare -- Single implementation for both target shapes.
export function stageTemplateCompilerTextInstructions(
  request: TemplateCompilerTextInstructionStagingRequest,
  nativeInstruction?: InterpolationInstruction,
): TemplateCompilerTextTargetStaging | null {
  if (request.parseResult.kind !== ExpressionParseResultKind.InterpolationSuccess) {
    return null;
  }
  const expressions = request.parseResult.ast.expressions;
  if (expressions.length === 0 || request.sources.length !== expressions.length) {
    throw new Error(
      `Text instruction staging '${request.siteKey}' has ${expressions.length} holes and ${request.sources.length} source ranges.`,
    );
  }
  for (const [expressionChainIndex, expression] of expressions.entries()) {
    const source = request.sources[expressionChainIndex]!;
    if (
      source.expressionChainIndex !== expressionChainIndex
      || !sameSpan(source.expressionSpan, expression.span)
    ) {
      throw new Error(
        `Text instruction staging '${request.siteKey}' lost source authority for hole ${expressionChainIndex}.`,
      );
    }
  }
  if (nativeInstruction != null) {
    return new TemplateCompilerTextInstructionStaging(
      textInstructionStagingAuthority, request.siteKey, request.occurrenceKey, request.node,
      request.expressionProductHandle, request.parseResult, request.sources, [], [nativeInstruction],
    );
  }
  const holes = expressions.map((expression, expressionChainIndex) => {
    const source = request.sources[expressionChainIndex]!;
    const instruction = request.authority.create(
      new TemplateCompilerTextInstructionAllocationRequest(
        request.siteKey,
        request.occurrenceKey,
        expressionChainIndex,
        source,
      ),
      (allocation) => new TextBindingInstruction(
        allocation.productHandle,
        allocation.identityHandle,
        request.node,
        request.expressionProductHandle,
        expressionChainIndex,
        source.sourceAddressHandle,
      ),
    );
    if (
      instruction.node !== request.node
      || instruction.expressionProductHandle !== request.expressionProductHandle
      || instruction.expressionChainIndex !== expressionChainIndex
      || instruction.sourceAddressHandle !== source.sourceAddressHandle
    ) {
      throw new Error(`Text instruction staging authority changed hole ${expressionChainIndex}.`);
    }
    return new TemplateCompilerTextInstructionHole(
      expressionChainIndex,
      expression.span,
      source,
      instruction,
    );
  });
  if (new Set(holes.map((hole) => hole.instruction.productHandle)).size !== holes.length) {
    throw new Error(`Text instruction staging '${request.siteKey}' reused an instruction product handle.`);
  }
  return new TemplateCompilerTextInstructionStaging(
    textInstructionStagingAuthority,
    request.siteKey,
    request.occurrenceKey,
    request.node,
    request.expressionProductHandle,
    request.parseResult,
    request.sources,
    holes,
    holes.map(hole => hole.instruction),
  );
}

function sameSpan(left: SourceSpan, right: SourceSpan): boolean {
  return left.start === right.start
    && left.end === right.end
    && left.file?.id === right.file?.id;
}
