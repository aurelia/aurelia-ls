import { describeAddress, type SemanticSourceReference } from '../api/source-reference.js';
import type { ProductHandle } from '../kernel/handles.js';
import { sameHydrateElementOwnership } from './runtime-hydrate-element-ownership.js';
import { isRuntimeAuComposeInstruction } from './runtime-composition-compiler-demand.js';
import type { KernelStore } from '../kernel/store.js';
import {
  projectRuntimeExpressionAstValue,
  RuntimeExpressionAstProjectionState,
} from '../expression/runtime-ast-value.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { shouldDefaultToTwoWay } from './attribute-mapper.js';
import { BuiltInBindingCommandName } from './built-in-syntax.js';
import {
  HtmlElement,
} from './html-ir.js';
import {
  expressionProductHandlesForInstruction,
  HydrateElementInstruction,
  PropertyBindingInstruction,
  SpreadTransferedBindingInstruction,
  SpreadValueBindingInstruction,
  type TemplateInstruction,
} from './instruction-ir.js';
import { TemplateProductDetails } from './product-details.js';
import {
  capturedAttributeSyntaxForDynamicInstruction,
  resourceLocalDynamicTemplateInstructions,
  resourceLocalRuntimeSpreadCompilations,
} from './runtime-resource-ownership.js';
import type { RuntimeSpreadCompilation } from './runtime-spread-compilation.js';
import { readSpreadAttributeOwner } from './runtime-spread-compile-host.js';
import { RuntimeRendererSpreadCompileState } from './runtime-renderer.js';
import {
  projectTemplateCompilerCompiledHandoffInstructionValue,
  sameCompiledAttributeSite,
  type TemplateCompilerCompiledHandoffSpreadCase,
  type TemplateCompilerCompiledHandoffSpreadExpressionEntry,
  type TemplateCompilerCompiledHandoffSpreadPlan,
} from './template-compiler-compiled-handoff-value.js';
import type { TemplateCompilerContextFamilyValue } from './template-compiler-context-family-value.js';
import { CompilerTransformedTemplateElement } from './template-structure.js';
import { runtimeLocalName } from './runtime-dom-name.js';
import {
  projectTemplateCompilerRuntimeInstructionClosure,
  TemplateCompilerRuntimeInstructionFamilyState,
  TemplateCompilerRuntimeResourceRepresentation,
  type TemplateCompilerRuntimeInstructionClosureValue,
} from './template-instruction-runtime-value.js';
import { runtimeAcceptedBindingExpressionAstForParse } from './expression-parse-projection.js';
import { readTemplateExpressionParse } from './expression-parse-product.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';
import { TemplateExpressionParseState, type TemplateExpressionParse } from './value-site.js';

export const enum RuntimeSpreadCompilationHandoffState {
  Exact = 'exact',
  Open = 'open',
  Pending = 'pending',
  Ineligible = 'ineligible',
}

export class RuntimeSpreadCompilationHandoffReason {
  constructor(
    readonly reasonKind: string,
    readonly summary: string,
    readonly stableKeys: readonly string[] = [],
    readonly source: SemanticSourceReference | null = null,
  ) {}
}

export class RuntimeSpreadCompilationHandoffResult {
  constructor(
    readonly state: RuntimeSpreadCompilationHandoffState,
    readonly plansByInstruction: ReadonlyMap<HydrateElementInstruction, TemplateCompilerCompiledHandoffSpreadPlan>,
    /** Exact run-local instruction closures whose detached roots populate the spread plans. */
    readonly instructionClosures: readonly TemplateCompilerRuntimeInstructionClosureValue[],
    readonly reasons: readonly RuntimeSpreadCompilationHandoffReason[],
    /** Parser requests in the static rows, outside any compileSpread invocation. */
    readonly directExpressions: readonly TemplateCompilerCompiledHandoffSpreadExpressionEntry[] = [],
  ) {
    const exact = state === RuntimeSpreadCompilationHandoffState.Exact;
    if (
      exact !== (reasons.length === 0)
      || (!exact && (plansByInstruction.size > 0 || instructionClosures.length > 0 || directExpressions.length > 0))
    ) {
      throw new Error('Runtime spread compilation handoff lost exact or unavailable ownership.');
    }
  }
}

export interface RuntimeSpreadCompilationHandoffRequest {
  readonly resource: TemplateResourceRuntimeAnalysisEmission;
  readonly family: TemplateCompilerContextFamilyValue;
  readonly requestorFamiliesByDefinitionProduct: ReadonlyMap<ProductHandle, TemplateCompilerContextFamilyValue>;
  readonly store: KernelStore;
}

interface SpreadPlanAccumulator {
  readonly cases: TemplateCompilerCompiledHandoffSpreadCase[];
  readonly caseByRuntimeKey: Map<string, TemplateCompilerCompiledHandoffSpreadCase>;
}

interface OneLevelStaticSpreadCoverage {
  readonly ownerByCompilation: ReadonlyMap<RuntimeSpreadCompilation, HydrateElementInstruction>;
}

/** Detach resource-local runtime spread invocations onto the browser-final HydrateElement that owns their captures. */
export function projectRuntimeSpreadCompilationHandoffs(
  request: RuntimeSpreadCompilationHandoffRequest,
): RuntimeSpreadCompilationHandoffResult {
  const accumulators = new Map<HydrateElementInstruction, SpreadPlanAccumulator>();
  const instructionClosures: TemplateCompilerRuntimeInstructionClosureValue[] = [];
  const dynamicInstructions = new Map(
    [...request.resource.runtimeAnalysis.runtimeRendering.dynamicInstructions,
      ...request.resource.runtimeAnalysis.runtimeComposition.spreads.instructions].map((instruction) => [
      instruction.productHandle,
      instruction,
    ]),
  );
  const dynamicParses = new Map(
    [...request.resource.runtimeAnalysis.runtimeRendering.dynamicExpressionParses,
      ...request.resource.runtimeAnalysis.runtimeComposition.spreads.expressionParses].map((parse) => [
      parse.productHandle,
      parse,
    ]),
  );
  const hydrateElements = request.family.instructions.filter((instruction): instruction is HydrateElementInstruction =>
    instruction instanceof HydrateElementInstruction
  );
  const compilations = resourceLocalRuntimeSpreadCompilations(request.resource);
  const coverage = proveOneLevelStaticSpreadCoverage(request,
    hydrateElements.filter(instruction => !isRuntimeAuComposeInstruction(request.store, instruction)),
    compilations.filter(compilation => compilation.origin.kind === 'template'));
  if (coverage instanceof RuntimeSpreadCompilationHandoffReason) {
    return new RuntimeSpreadCompilationHandoffResult(
      coverage.reasonKind === 'spread-invocation-coverage-ambiguous'
        ? RuntimeSpreadCompilationHandoffState.Ineligible
        : RuntimeSpreadCompilationHandoffState.Open,
      new Map(),
      [],
      [coverage],
    );
  }

  const ownerByCompilation = new Map(coverage.ownerByCompilation);
  const onward = compilations.filter(row => row.origin.kind === 'composition-template');
  for (const compilation of compilations) {
    const origin = compilation.origin;
    if (origin.kind !== 'composition-host') continue;
    const sourceOwner = compilation.capturedAttributeContextInstructionProductHandle == null ? null
      : request.store.readProductDetail(TemplateProductDetails.Instruction, compilation.capturedAttributeContextInstructionProductHandle);
    const owners = sourceOwner instanceof HydrateElementInstruction
      ? hydrateElements.filter(owner => sameHydrateElementOwnership(owner, sourceOwner)
        && isRuntimeAuComposeInstruction(request.store, owner)) : [];
    if (owners.length !== 1) return unavailable(RuntimeSpreadCompilationHandoffState.Open,
      'composition-spread-owner-unavailable', 'Composition spread has no unique browser-final capture owner.',
      [compilation.spreadInstructionProductHandle]);
    ownerByCompilation.set(compilation, owners[0]!);
    if (origin.retainedCaptureSyntaxProductHandles.length === 0) continue;
    const target = compilation.targetDefinitionProductHandle;
    const family = target == null ? null : request.requestorFamiliesByDefinitionProduct.get(target);
    if (family == null) continue; // Missing compiled targets are refused in browser-final reconciliation below.
    // Capture precedes spread lowering. A nested capturing element can carry ...$attrs into a
    // different view without leaving any spread instruction in this one.
    for (const instruction of family.instructions) {
      if (!(instruction instanceof HydrateElementInstruction)) continue;
      for (const handle of instruction.captureSyntaxProductHandles) {
        const syntax = request.store.readProductDetail(TemplateProductDetails.AttributeSyntax, handle);
        if (syntax?.target === '...$attrs') return unavailable(
          RuntimeSpreadCompilationHandoffState.Open, 'composition-recaptured-transfer-open',
          'AuCompose cannot precompile ...$attrs recaptured by another component. '
            + 'Forward directly to one native element in the composed view instead.',
          [origin.contextProductHandle, instruction.productHandle, handle],
          describeAddress(request.store, syntax.sourceAddressHandle),
        );
      }
    }
    const sites = family.instructions.filter(instruction => instruction instanceof SpreadTransferedBindingInstruction);
    if (sites.length === 0) continue;
    const matches = onward.filter(candidate => candidate.origin.kind === 'composition-template'
      && candidate.origin.contextProductHandle === origin.contextProductHandle
      && candidate.requestorDefinitionProductHandle === target);
    const forwarded = matches[0];
    if (sites.length !== 1 || matches.length !== 1 || forwarded == null
      || forwarded.targetDefinitionExplicit || forwarded.targetDefinitionProductHandle != null
      || forwarded.capturedAttributeContextInstructionProductHandle !== compilation.capturedAttributeContextInstructionProductHandle
      || !sameHandles(forwarded.capturedSyntaxProductHandles, origin.retainedCaptureSyntaxProductHandles)) {
      return unavailable(RuntimeSpreadCompilationHandoffState.Open, 'composition-forwarded-capture-open',
        'Retained AuCompose attributes require one ...$attrs site on a native element in the selected static component view.',
        [origin.contextProductHandle, ...sites.map(site => site.productHandle)]);
    }
    ownerByCompilation.set(forwarded, owners[0]!);
  }
  if (onward.some(row => !ownerByCompilation.has(row))) return unavailable(
    RuntimeSpreadCompilationHandoffState.Ineligible, 'composition-forwarded-capture-unowned',
    'A composition spread has no matching retained partition on its browser-final capture owner.',
    onward.map(row => row.spreadInstructionProductHandle),
  );

  for (const compilation of compilations) {
    if (compilation.state === RuntimeRendererSpreadCompileState.NoCapturedAttributes && compilation.origin.kind === 'template') continue;
    if (compilation.state === RuntimeRendererSpreadCompileState.Open) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Open,
        'spread-compilation-open',
        compilation.summary ?? 'Runtime spread compilation remained open.',
        [compilation.spreadInstructionProductHandle, ...compilation.reasonKinds],
      );
    }
    if (compilation.state === RuntimeRendererSpreadCompileState.Invalid) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Ineligible,
        'spread-compilation-invalid',
        compilation.summary ?? 'Runtime spread compilation reached a framework refusal.',
        [compilation.spreadInstructionProductHandle],
      );
    }

    const owner = ownerByCompilation.get(compilation);
    if (owner == null) {
      throw new Error('Exact one-level spread coverage lost an observed compilation owner.');
    }
    const captureOrdinals = compilation.capturedSyntaxProductHandles.map(handle => owner.captureSyntaxProductHandles.indexOf(handle));
    const composition = compilation.origin.kind === 'composition-host' ? compilation.origin : null;
    const retainedOrdinals = composition?.retainedCaptureSyntaxProductHandles.map(handle => owner.captureSyntaxProductHandles.indexOf(handle)) ?? [];
    const validPartition = composition != null
      ? orderedCaptureOrdinals(captureOrdinals) && orderedCaptureOrdinals(retainedOrdinals)
        && new Set([...captureOrdinals, ...retainedOrdinals]).size === owner.captureSyntaxProductHandles.length
        && captureOrdinals.length + retainedOrdinals.length === owner.captureSyntaxProductHandles.length
      : compilation.origin.kind === 'composition-template'
        ? orderedCaptureOrdinals(captureOrdinals) // Exact equality with the host's retained partition was proved above.
        : sameHandles(compilation.capturedSyntaxProductHandles, owner.captureSyntaxProductHandles);
    if (!validPartition) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Ineligible,
        'spread-capture-membership-mismatch',
        'Runtime spread compilation captures do not form the exact browser-final capture sequence or partition.',
        [owner.productHandle, ...compilation.capturedSyntaxProductHandles, ...owner.captureSyntaxProductHandles],
      );
    }
    const finalTarget = reconcileBrowserFinalSpreadTarget(request, compilation, dynamicInstructions);
    if (finalTarget instanceof RuntimeSpreadCompilationHandoffReason) {
      return new RuntimeSpreadCompilationHandoffResult(
        RuntimeSpreadCompilationHandoffState.Open,
        new Map(),
        [],
        [finalTarget],
      );
    }
    if (compilation.state === RuntimeRendererSpreadCompileState.NoCapturedAttributes) {
      if (!accumulators.has(owner)) accumulators.set(owner, { cases: [], caseByRuntimeKey: new Map() });
      continue;
    }

    const roots = readInstructions(compilation.rootInstructionProductHandles, dynamicInstructions);
    const created = readInstructions(compilation.createdInstructionProductHandles, dynamicInstructions);
    const parses = readParses(compilation.expressionParseProductHandles, dynamicParses);
    if (roots == null || created == null || parses == null) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Pending,
        'spread-compilation-product-unavailable',
        'Runtime spread compilation lost an instruction or expression-parse product before detachment.',
        [compilation.spreadInstructionProductHandle],
      );
    }
    // AuCompose's transfer context skips to its construction context's parent. SpreadBinding.create
    // consumes this return value recursively, retaining the explicit target definition. Neither the
    // composed host nor the single native forwarding site proves that ancestor's captures.
    const recursive = composition == null ? null : roots.find(row => row instanceof SpreadTransferedBindingInstruction);
    if (recursive != null) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Open, 'composition-ancestor-spread-open',
        'AuCompose cannot precompile ...$attrs transferred to the host without an exact ancestor capture plan. '
          + 'Pass the individual attributes on <au-compose> instead.',
        [compilation.spreadInstructionProductHandle, recursive.productHandle],
        describeAddress(request.store, recursive.sourceAddressHandle),
      );
    }
    const parseMembership = new Set(parses.map((parse) => parse.productHandle));
    if (created.some((instruction) => expressionProductHandlesForInstruction(instruction).some((handle) =>
      !parseMembership.has(handle)
    ))) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Ineligible,
        'spread-expression-membership-mismatch',
        'Runtime spread compilation created an instruction whose expression parse is outside the invocation carrier.',
        [compilation.spreadInstructionProductHandle],
      );
    }

    let projected;
    try {
      projected = projectTemplateCompilerRuntimeInstructionClosure({
        compilerTarget: request.resource.compilation.compilerWorld.compilerTarget,
        rootInstructions: roots,
        createdInstructions: created,
        productDetails: request.store,
        resourceRepresentation: TemplateCompilerRuntimeResourceRepresentation.Name,
      });
    } catch (error) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Ineligible,
        'spread-instruction-closure-invalid',
        error instanceof Error ? error.message : String(error),
        [compilation.spreadInstructionProductHandle],
      );
    }
    if (projected.state !== TemplateCompilerRuntimeInstructionFamilyState.Exact || projected.value == null) {
      return new RuntimeSpreadCompilationHandoffResult(
        projected.state === TemplateCompilerRuntimeInstructionFamilyState.Pending
          ? RuntimeSpreadCompilationHandoffState.Pending
          : RuntimeSpreadCompilationHandoffState.Ineligible,
        new Map(),
        [],
        projected.reasons.map((reason) => new RuntimeSpreadCompilationHandoffReason(
          reason.reasonKind,
          reason.summary,
          [reason.instructionProductHandle ?? '(none)'],
        )),
      );
    }

    const requestor = readCustomElementDefinition(
      request.store,
      compilation.requestorDefinitionProductHandle,
    );
    const targetDefinition = readCustomElementDefinition(
      request.store,
      finalTarget.definitionProductHandle,
    );
    if (requestor == null) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Pending,
        'spread-requestor-or-target-unavailable',
        'Runtime spread compilation requires current requestor and target identities for build lookup.',
        [
          compilation.requestorDefinitionProductHandle ?? '(none)',
          compilation.targetHtmlNodeProductHandle ?? '(none)',
        ],
      );
    }
    if (finalTarget.definitionProductHandle != null && targetDefinition == null) {
      return unavailable(
        RuntimeSpreadCompilationHandoffState.Pending,
        'spread-target-definition-unavailable',
        'Runtime spread compilation selected a target definition that is unavailable during detachment.',
        [finalTarget.definitionProductHandle],
      );
    }
    const residual = residualExpressions(request, created, dynamicParses);
    if (residual instanceof RuntimeSpreadCompilationHandoffReason) {
      return new RuntimeSpreadCompilationHandoffResult(
        RuntimeSpreadCompilationHandoffState.Pending,
        new Map(),
        [],
        [residual],
      );
    }
    const emptyDefinitionIds = new Map();
    const emptySpreadPlans = new Map();
    const spreadCase: TemplateCompilerCompiledHandoffSpreadCase = {
      requestorName: requestor.name,
      requestorKey: requestor.key,
      requestorDefinitionIdentity: composition == null ? requestor.identityHandle : null,
      captureOrdinals,
      target: {
        namespaceKind: finalTarget.element.namespace,
        namespaceUri: finalTarget.element.namespaceUri,
        localName: runtimeLocalName(finalTarget.element.tagName, finalTarget.element.namespace),
        targetDefinitionMatch: compilation.targetDefinitionExplicit
          ? 'explicit-definition'
          : 'structural',
        definitionName: targetDefinition?.name ?? null,
        definitionKey: targetDefinition?.key ?? null,
        definitionIdentity: targetDefinition?.identityHandle ?? null,
      },
      instructions: projected.value.roots.map((value) =>
        projectTemplateCompilerCompiledHandoffInstructionValue(value, emptyDefinitionIds, emptySpreadPlans)
      ),
      residualExpressions: residual,
    };
    instructionClosures.push(projected.value);
    let accumulator = accumulators.get(owner);
    if (accumulator == null) {
      accumulator = { cases: [], caseByRuntimeKey: new Map() };
      accumulators.set(owner, accumulator);
    }
    const key = runtimeSpreadCompilationHandoffCaseKey(spreadCase);
    const previous = accumulator.caseByRuntimeKey.get(key);
    if (previous != null) {
      if (!runtimeSpreadCompilationHandoffCasesEquivalent(previous, spreadCase)) {
        return unavailable(
          RuntimeSpreadCompilationHandoffState.Ineligible,
          'spread-runtime-key-collision',
          'Two runtime spread invocations share one build lookup key but produce different outputs.',
          [owner.productHandle, key],
        );
      }
      continue;
    }
    accumulator.caseByRuntimeKey.set(key, spreadCase);
    accumulator.cases.push(spreadCase);
  }

  const localDynamicInstructions = resourceLocalDynamicTemplateInstructions(request.resource);
  const coveredDynamicInstructions = instructionClosures.flatMap((closure) =>
    closure.instructions.map((entry) => entry.instruction)
  );
  const localProducts = new Set(localDynamicInstructions.map((instruction) => instruction.productHandle));
  const coveredProducts = new Set(coveredDynamicInstructions.map((instruction) => instruction.productHandle));
  const missingProducts = [...localProducts].filter((productHandle) => !coveredProducts.has(productHandle));
  const foreignProducts = [...coveredProducts].filter((productHandle) => !localProducts.has(productHandle));
  if (missingProducts.length > 0 || foreignProducts.length > 0) {
    return unavailable(
      RuntimeSpreadCompilationHandoffState.Open,
      'spread-dynamic-instruction-coverage-incomplete',
      'Exact runtime spread handoff does not cover the complete resource-local dynamic instruction inventory.',
      [...missingProducts, ...foreignProducts],
    );
  }
  if (coveredProducts.size !== coveredDynamicInstructions.length) {
    return unavailable(
      RuntimeSpreadCompilationHandoffState.Ineligible,
      'spread-dynamic-instruction-coverage-ambiguous',
      'More than one runtime spread closure claims the same resource-local dynamic instruction.',
      coveredDynamicInstructions.map((instruction) => instruction.productHandle),
    );
  }

  const direct = residualExpressions(request, request.family.instructions);
  if (direct instanceof RuntimeSpreadCompilationHandoffReason) {
    return new RuntimeSpreadCompilationHandoffResult(
      RuntimeSpreadCompilationHandoffState.Pending, new Map(), [], [direct],
    );
  }
  return new RuntimeSpreadCompilationHandoffResult(
    RuntimeSpreadCompilationHandoffState.Exact,
    new Map([...accumulators].map(([instruction, accumulator]) => [
      instruction,
      { cases: accumulator.cases },
    ])),
    instructionClosures,
    [],
    direct,
  );
}

function proveOneLevelStaticSpreadCoverage(
  request: RuntimeSpreadCompilationHandoffRequest,
  browserOwners: readonly HydrateElementInstruction[],
  compilations: readonly RuntimeSpreadCompilation[],
): OneLevelStaticSpreadCoverage | RuntimeSpreadCompilationHandoffReason {
  const authoredOwners = request.resource.compilation.compiledTemplate.instructions
    .filter((instruction): instruction is HydrateElementInstruction =>
      instruction instanceof HydrateElementInstruction
    );
  const expectedByOwner = new Map<HydrateElementInstruction, {
    readonly requestorProductHandle: ProductHandle;
    readonly spreadSite: SpreadTransferedBindingInstruction;
  }>();

  for (const owner of browserOwners) {
    if (owner.captureSyntaxProductHandles.length === 0) continue;
    const requestorProductHandle = owner.definitionProductHandle;
    if (requestorProductHandle == null) {
      return spreadTargetReason(
        'spread-invocation-coverage-incomplete',
        'A nonempty browser-final capture owner has no requestor definition for static spread coverage.',
        [owner.productHandle],
      );
    }
    const requestorFamily = request.requestorFamiliesByDefinitionProduct.get(requestorProductHandle) ?? null;
    if (requestorFamily == null) {
      return spreadTargetReason(
        'spread-invocation-coverage-incomplete',
        'A nonempty browser-final capture owner has no unique requestor family for static spread coverage.',
        [owner.productHandle, requestorProductHandle ?? '(none)'],
      );
    }
    const spreadSites = requestorFamily.instructions.filter(
      (instruction): instruction is SpreadTransferedBindingInstruction =>
        instruction instanceof SpreadTransferedBindingInstruction
    );
    if (spreadSites.length === 0) continue;
    if (spreadSites.length !== 1) {
      return spreadTargetReason(
        'spread-invocation-coverage-incomplete',
        `One-level static spread closure requires exactly one requestor spread site; found ${spreadSites.length}.`,
        [owner.productHandle, requestorProductHandle, ...spreadSites.map((site) => site.productHandle)],
      );
    }
    const matchingAuthoredOwners = authoredOwners.filter((candidate) =>
      sameHydrateElementOwnership(owner, candidate)
    );
    if (matchingAuthoredOwners.length !== 1) {
      return spreadTargetReason(
        matchingAuthoredOwners.length === 0
          ? 'spread-invocation-coverage-incomplete'
          : 'spread-invocation-coverage-ambiguous',
        `Browser-final capture owner selected ${matchingAuthoredOwners.length} authored owner(s) for spread coverage.`,
        [owner.productHandle, ...matchingAuthoredOwners.map((candidate) => candidate.productHandle)],
      );
    }
    expectedByOwner.set(owner, {
      requestorProductHandle,
      spreadSite: spreadSites[0]!,
    });
  }

  const carriersByOwner = new Map<HydrateElementInstruction, RuntimeSpreadCompilation[]>();
  const ownerByCompilation = new Map<RuntimeSpreadCompilation, HydrateElementInstruction>();
  for (const compilation of compilations) {
    if (compilation.state === RuntimeRendererSpreadCompileState.NoCapturedAttributes) continue;
    const contextProductHandle = compilation.capturedAttributeContextInstructionProductHandle;
    const contextInstruction = contextProductHandle == null
      ? null
      : request.store.readProductDetail(TemplateProductDetails.Instruction, contextProductHandle);
    const owners = !(contextInstruction instanceof HydrateElementInstruction)
      ? []
      : browserOwners.filter((owner) => sameHydrateElementOwnership(owner, contextInstruction));
    if (owners.length !== 1) {
      return spreadTargetReason(
        owners.length === 0
          ? 'spread-invocation-coverage-incomplete'
          : 'spread-invocation-coverage-ambiguous',
        `Observed spread compilation selected ${owners.length} browser-final capture owner(s).`,
        [compilation.spreadInstructionProductHandle, contextProductHandle ?? '(none)'],
      );
    }
    const owner = owners[0]!;
    const expected = expectedByOwner.get(owner);
    const observedSite = request.store.readProductDetail(
      TemplateProductDetails.Instruction,
      compilation.spreadInstructionProductHandle,
    );
    if (
      expected == null
      || compilation.requestorDefinitionProductHandle !== expected.requestorProductHandle
      || !(observedSite instanceof SpreadTransferedBindingInstruction)
      || !sameSpreadInstructionOwnership(expected.spreadSite, observedSite)
    ) {
      return spreadTargetReason(
        'spread-invocation-coverage-incomplete',
        'Observed spread compilation is outside the supported one-level static owner/site coverage.',
        [owner.productHandle, compilation.spreadInstructionProductHandle],
      );
    }
    const carriers = carriersByOwner.get(owner) ?? [];
    carriers.push(compilation);
    carriersByOwner.set(owner, carriers);
    ownerByCompilation.set(compilation, owner);
  }

  for (const [owner, expected] of expectedByOwner) {
    const carriers = carriersByOwner.get(owner) ?? [];
    if (carriers.length === 0) {
      return spreadTargetReason(
        'spread-invocation-coverage-incomplete',
        'A runtime-reachable nonempty capture owner has no observed static spread compilation.',
        [owner.productHandle, expected.requestorProductHandle, expected.spreadSite.productHandle],
      );
    }
    if (carriers.length !== 1) {
      return spreadTargetReason(
        'spread-invocation-coverage-ambiguous',
        `A runtime-reachable nonempty capture owner has ${carriers.length} observed spread compilations.`,
        [owner.productHandle, ...carriers.map((carrier) => carrier.spreadInstructionProductHandle)],
      );
    }
  }

  return { ownerByCompilation };
}

/** Runtime-computable lookup identity; effective world lookup is diagnostic-only unless targetDef was explicit. */
export function runtimeSpreadCompilationHandoffCaseKey(
  spreadCase: TemplateCompilerCompiledHandoffSpreadCase,
): string {
  const target = spreadCase.target;
  return JSON.stringify([
    spreadCase.requestorName,
    spreadCase.requestorKey,
    spreadCase.requestorDefinitionIdentity,
    spreadCase.captureOrdinals,
    target.namespaceUri,
    target.localName,
    target.targetDefinitionMatch,
    target.targetDefinitionMatch === 'explicit-definition' ? target.definitionName : null,
    target.targetDefinitionMatch === 'explicit-definition' ? target.definitionKey : null,
    target.targetDefinitionMatch === 'explicit-definition' ? target.definitionIdentity : null,
  ]);
}

/** Coalescing equality over runtime-emitted behavior; structural effective-definition details remain diagnostic-only. */
export function runtimeSpreadCompilationHandoffCasesEquivalent(
  left: TemplateCompilerCompiledHandoffSpreadCase,
  right: TemplateCompilerCompiledHandoffSpreadCase,
): boolean {
  return JSON.stringify(runtimeSpreadCompilationComparableCase(left))
    === JSON.stringify(runtimeSpreadCompilationComparableCase(right));
}

interface BrowserFinalSpreadTarget {
  readonly element: Pick<CompilerTransformedTemplateElement, 'tagName' | 'namespace' | 'namespaceUri'>;
  readonly definitionProductHandle: ProductHandle | null;
}

function reconcileBrowserFinalSpreadTarget(
  request: RuntimeSpreadCompilationHandoffRequest,
  compilation: RuntimeSpreadCompilation,
  dynamicInstructions: ReadonlyMap<ProductHandle, TemplateInstruction>,
): BrowserFinalSpreadTarget | RuntimeSpreadCompilationHandoffReason {
  if (compilation.origin.kind === 'composition-host') {
    const { host, contextProductHandle } = compilation.origin;
    const context = request.store.readProductDetail(TemplateProductDetails.CompositionContext, contextProductHandle);
    const targetDefinition = readCustomElementDefinition(request.store, compilation.targetDefinitionProductHandle);
    const targetFamily = compilation.targetDefinitionProductHandle == null ? null
      : request.requestorFamiliesByDefinitionProduct.get(compilation.targetDefinitionProductHandle);
    if (context == null || targetDefinition == null || targetFamily == null
      || request.store.readProductDetail(TemplateProductDetails.HtmlNode, host.productHandle) !== host
      || !compilation.targetDefinitionExplicit
      || runtimeLocalName(targetDefinition.name, host.namespace) !== host.tagName) {
      return spreadTargetReason('composition-spread-target-unavailable',
        'Composition spread lost its generated host, context or exact emitted target definition.', [contextProductHandle]);
    }
    return { element: { tagName: host.tagName, namespace: host.namespace, namespaceUri: 'http://www.w3.org/1999/xhtml' },
      definitionProductHandle: targetDefinition.productHandle };
  }
  const requestorProductHandle = compilation.requestorDefinitionProductHandle;
  const family = requestorProductHandle == null
    ? null
    : request.requestorFamiliesByDefinitionProduct.get(requestorProductHandle) ?? null;
  if (family == null) {
    return spreadTargetReason(
      'spread-requestor-family-unavailable',
      'Runtime spread compilation has no exact browser-final requestor family.',
      [requestorProductHandle ?? '(none)'],
    );
  }
  const targetProductHandle = compilation.targetHtmlNodeProductHandle;
  const rows = family.contexts.flatMap((context) => context.rows).filter((row) =>
    row.target.htmlNode?.productHandle === targetProductHandle
  );
  if (rows.length !== 1) {
    return spreadTargetReason(
      rows.length === 0 ? 'spread-final-target-unavailable' : 'spread-final-target-ambiguous',
      `Runtime spread compilation selected ${rows.length} browser-final target row(s).`,
      [requestorProductHandle ?? '(none)', targetProductHandle ?? '(none)'],
    );
  }
  const row = rows[0]!;
  const logicalTarget = row.geometry.logicalTarget;
  if (!(logicalTarget instanceof CompilerTransformedTemplateElement)) {
    return spreadTargetReason(
      'spread-final-target-not-element',
      'Runtime spread compilation target is not a browser-final element.',
      [row.target.productHandle, logicalTarget.productHandle],
    );
  }
  const authoredTarget = targetProductHandle == null
    ? null
    : request.store.readProductDetail(TemplateProductDetails.HtmlNode, targetProductHandle);
  if (!(authoredTarget instanceof HtmlElement)) {
    return spreadTargetReason(
      'spread-authored-target-unavailable',
      'Runtime spread compilation lost its authored target element before browser-final reconciliation.',
      [targetProductHandle ?? '(none)'],
    );
  }
  const authoredLocalName = runtimeLocalName(authoredTarget.tagName, authoredTarget.namespace);
  const finalLocalName = runtimeLocalName(logicalTarget.tagName, logicalTarget.namespace);
  if (authoredTarget.namespace !== logicalTarget.namespace || authoredLocalName !== finalLocalName) {
    return spreadTargetReason(
      'spread-target-browser-divergence',
      'Authored and browser-final runtime spread targets disagree in namespace or local name.',
      [
        authoredTarget.namespace,
        authoredLocalName,
        logicalTarget.namespace,
        finalLocalName,
      ],
    );
  }

  const originalSpreadInstruction = request.store.readProductDetail(
    TemplateProductDetails.Instruction,
    compilation.spreadInstructionProductHandle,
  );
  const spreadInstructions = originalSpreadInstruction instanceof SpreadTransferedBindingInstruction
    ? row.instructions.filter((instruction): instruction is SpreadTransferedBindingInstruction =>
        instruction instanceof SpreadTransferedBindingInstruction
        && sameSpreadInstructionOwnership(instruction, originalSpreadInstruction)
      )
    : [];
  if (spreadInstructions.length !== 1) {
    return spreadTargetReason(
      spreadInstructions.length === 0 ? 'spread-final-instruction-unavailable' : 'spread-final-instruction-ambiguous',
      `Runtime spread compilation selected ${spreadInstructions.length} browser-final spread instruction(s).`,
      [compilation.spreadInstructionProductHandle, row.target.productHandle],
    );
  }

  const hydrateElements = row.instructions.filter((instruction): instruction is HydrateElementInstruction =>
    instruction instanceof HydrateElementInstruction
  );
  if (hydrateElements.length > 1) {
    return spreadTargetReason(
      'spread-final-target-definition-ambiguous',
      'Runtime spread target has more than one browser-final HydrateElement definition owner.',
      hydrateElements.map((instruction) => instruction.productHandle),
    );
  }
  const finalDefinitionProductHandle = hydrateElements[0]?.definitionProductHandle ?? null;
  if (finalDefinitionProductHandle !== compilation.targetDefinitionProductHandle) {
    return spreadTargetReason(
      'spread-final-target-definition-mismatch',
      'Runtime spread effective target definition disagrees with the browser-final target row.',
      [
        compilation.targetDefinitionProductHandle ?? '(none)',
        finalDefinitionProductHandle ?? '(none)',
      ],
    );
  }
  // Spread compilation happens at render time. A hook or a consumed interpolation can change
  // the receiving element's mapper inputs before the forwarded .bind command sees it.
  const defaults = compilation.rootInstructionProductHandles.map(handle => dynamicInstructions.get(handle))
    .filter((instruction): instruction is PropertyBindingInstruction => instruction instanceof PropertyBindingInstruction
      && instruction.command?.name === BuiltInBindingCommandName.Bind);
  if (finalDefinitionProductHandle == null && defaults.length > 0) {
    const authored = readSpreadAttributeOwner(request.store, authoredTarget);
    const context = family.contexts.find(candidate => candidate.rows.includes(row))!;
    const effective = {
      tagName: logicalTarget.tagName,
      namespace: logicalTarget.namespace,
      attributes: context.attributes.filter(attribute => attribute.owner.productHandle === logicalTarget.productHandle)
        .map(attribute => ({ rawName: attribute.name, value: attribute.value })),
    };
    for (const instruction of defaults) {
      const syntax = capturedAttributeSyntaxForDynamicInstruction(request.resource, instruction);
      if (authored == null || syntax == null
        || shouldDefaultToTwoWay(authored, syntax.target) !== shouldDefaultToTwoWay(effective, syntax.target)) {
        return new RuntimeSpreadCompilationHandoffReason(
          'spread-target-binding-mode-unproven',
          'Cannot guarantee the default spread binding mode on the final receiving element. '
            + 'Use an explicit .two-way or .to-view binding instead.',
          [compilation.spreadInstructionProductHandle, instruction.productHandle],
          describeAddress(request.store, instruction.sourceAddressHandle),
        );
      }
    }
  }
  return { element: logicalTarget, definitionProductHandle: finalDefinitionProductHandle };
}

function sameSpreadInstructionOwnership(
  current: SpreadTransferedBindingInstruction,
  observed: SpreadTransferedBindingInstruction,
): boolean {
  return current.identityHandle === observed.identityHandle
    || (
      current.node.productHandle === observed.node.productHandle
      && current.attribute.productHandle === observed.attribute.productHandle
      && current.sourceAddressHandle === observed.sourceAddressHandle
    );
}

function spreadTargetReason(
  reasonKind: string,
  summary: string,
  stableKeys: readonly (string | number)[],
): RuntimeSpreadCompilationHandoffReason {
  return new RuntimeSpreadCompilationHandoffReason(reasonKind, summary, stableKeys.map(String));
}

function runtimeSpreadCompilationComparableCase(
  spreadCase: TemplateCompilerCompiledHandoffSpreadCase,
): unknown {
  const target = spreadCase.target;
  return {
    requestorName: spreadCase.requestorName,
    requestorKey: spreadCase.requestorKey,
    requestorDefinitionIdentity: spreadCase.requestorDefinitionIdentity,
    captureOrdinals: spreadCase.captureOrdinals,
    target: {
      namespaceUri: target.namespaceUri,
      localName: target.localName,
      targetDefinitionMatch: target.targetDefinitionMatch,
      definitionName: target.targetDefinitionMatch === 'explicit-definition' ? target.definitionName : null,
      definitionKey: target.targetDefinitionMatch === 'explicit-definition' ? target.definitionKey : null,
      definitionIdentity: target.targetDefinitionMatch === 'explicit-definition' ? target.definitionIdentity : null,
    },
    instructions: spreadCase.instructions,
    residualExpressions: spreadCase.residualExpressions,
  };
}

function readInstructions(
  handles: readonly ProductHandle[],
  instructions: ReadonlyMap<ProductHandle, TemplateInstruction>,
): readonly TemplateInstruction[] | null {
  const values = handles.map((handle) => instructions.get(handle) ?? null);
  return values.some((value) => value == null) ? null : values as readonly TemplateInstruction[];
}

function readParses(
  handles: readonly ProductHandle[],
  parses: ReadonlyMap<ProductHandle, TemplateExpressionParse>,
): readonly TemplateExpressionParse[] | null {
  const values = handles.map((handle) => parses.get(handle) ?? null);
  return values.some((value) => value == null) ? null : values as readonly TemplateExpressionParse[];
}

function readCustomElementDefinition(
  store: KernelStore,
  productHandle: ProductHandle | null,
): CustomElementDefinition | null {
  if (productHandle == null) return null;
  const definition = store.readProductDetail(ResourceProductDetails.Definition, productHandle);
  return definition instanceof CustomElementDefinition ? definition : null;
}

/**
 * SpreadValueRenderer parses the exact string at render time. The compiler deliberately does not
 * parse direct "...item" or "...$bindables" syntax. Reconnect the final instruction to the earlier
 * semantic value site, not a same-spelled expression elsewhere or a replaced hook attribute.
 */
function directSpreadParse(
  request: RuntimeSpreadCompilationHandoffRequest,
  instruction: SpreadValueBindingInstruction,
): TemplateExpressionParse | null {
  const matches = request.resource.compilation.compiledTemplate.instructions.filter(
    (candidate): candidate is SpreadValueBindingInstruction =>
      candidate instanceof SpreadValueBindingInstruction
      && candidate.target === instruction.target
      && candidate.value === instruction.value
      && sameCompiledAttributeSite(candidate, instruction, request.store),
  );
  return matches.length === 1 ? readTemplateExpressionParse(request.store, matches[0]!.expressionProductHandle) : null;
}

function residualExpressions(
  request: RuntimeSpreadCompilationHandoffRequest,
  instructions: readonly TemplateInstruction[],
  dynamicParses?: ReadonlyMap<ProductHandle, TemplateExpressionParse>,
): readonly TemplateCompilerCompiledHandoffSpreadExpressionEntry[] | RuntimeSpreadCompilationHandoffReason {
  const compilerTarget = request.resource.compilation.compilerWorld.compilerTarget;
  const entries: TemplateCompilerCompiledHandoffSpreadExpressionEntry[] = [];
  for (const instruction of instructions) {
    if (!(instruction instanceof SpreadValueBindingInstruction)) continue;
    const parse = dynamicParses == null ? directSpreadParse(request, instruction)
      : instruction.expressionProductHandle == null ? null : dynamicParses.get(instruction.expressionProductHandle);
    const site = parse == null
      ? null
      : request.store.readProductDetail(TemplateProductDetails.ValueSite, parse.site.productHandle);
    const ast = parse == null ? null : runtimeAcceptedBindingExpressionAstForParse(parse);
    const projection = ast == null ? null : projectRuntimeExpressionAstValue(ast, compilerTarget);
    if (
      parse == null
      || parse.state !== TemplateExpressionParseState.Complete
      || site?.entryFamily == null
      || !runtimeSpreadResidualExpressionMatchesParserRequest(instruction, site)
      || projection?.state !== RuntimeExpressionAstProjectionState.Exact
      || projection.value == null
    ) {
      return new RuntimeSpreadCompilationHandoffReason(
        'spread-residual-expression-unavailable',
        `Cannot precompile the spread renderer's IsProperty request for ${JSON.stringify(instruction.value)}. `
          + 'Check the expression or bind the target properties individually.',
        [instruction.productHandle, parse?.productHandle ?? '(no matching spread parse)'],
        describeAddress(request.store, instruction.attribute.addressHandle ?? instruction.sourceAddressHandle),
      );
    }
    entries.push({ expressionType: site.entryFamily, source: site.rawValue, value: projection.value });
  }
  return entries;
}

/** RC2 SpreadValueRenderer reparses exactly `(instruction.from, IsProperty)`. */
export function runtimeSpreadResidualExpressionMatchesParserRequest(
  instruction: Pick<SpreadValueBindingInstruction, 'value'>,
  site: {
    readonly rawValue: string;
    readonly entryFamily: string | null;
  },
): boolean {
  return site.rawValue === instruction.value && site.entryFamily === 'IsProperty';
}

function sameHandles(left: readonly ProductHandle[], right: readonly ProductHandle[]): boolean {
  return left.length === right.length && left.every((handle, index) => handle === right[index]);
}

function orderedCaptureOrdinals(ordinals: readonly number[]): boolean {
  return ordinals.every((ordinal, index) => ordinal >= 0 && (index === 0 || ordinal > ordinals[index - 1]!));
}

function unavailable(
  state: Exclude<RuntimeSpreadCompilationHandoffState, RuntimeSpreadCompilationHandoffState.Exact>,
  reasonKind: string,
  summary: string,
  stableKeys: readonly (string | number)[],
  source: SemanticSourceReference | null = null,
): RuntimeSpreadCompilationHandoffResult {
  return new RuntimeSpreadCompilationHandoffResult(
    state,
    new Map(),
    [],
    [new RuntimeSpreadCompilationHandoffReason(reasonKind, summary, stableKeys.map(String), source)],
  );
}
