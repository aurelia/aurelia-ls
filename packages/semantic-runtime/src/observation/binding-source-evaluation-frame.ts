import ts from 'typescript';
import {
  StaticEvaluator,
  type StaticExpressionEvaluationResult,
} from '../evaluation/evaluator.js';
import {
  isEvaluatedProjectSource,
  type EvaluatedProjectSource,
  type StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import {
  normalizeModuleKey,
} from '../evaluation/module-graph.js';
import {
  type EvaluationClassValue,
  type EvaluationValue,
  type EvaluationFunctionValue,
} from '../evaluation/values.js';
import type { Container } from '../di/container.js';
import type {
  DiProviderActivationSession,
  DiProviderActivationView,
} from '../di/provider-activation.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { sourceExpressionForSourceAddress } from '../type-system/source-address-expression.js';

/** One isolated execution realm per pass, shared by that pass's readers.
 * Each reader still owns its activation state and evaluator budget. */
export class BindingSession {
  private opened?: { evaluation: StaticProjectEvaluationResult; activation: DiProviderActivationView | null };

  constructor(
    private readonly fork: () => StaticProjectEvaluationResult,
    private readonly activate: ((session: StaticProjectEvaluationResult) => DiProviderActivationView) | null,
  ) {}

  open() {
    if (!this.opened) {
      const evaluation = this.fork();
      this.opened = { evaluation, activation: this.activate?.(evaluation) ?? null };
    }
    return this.opened;
  }

  get executed(): boolean {
    return this.opened != null && RuntimeBindingSourceEvaluationFrame.executedIn(this.opened.evaluation);
  }
}

/**
 * Per binding-source value read frame over the project evaluation output.
 *
 * Follow-up reads must keep the source module's policy/runtime host and share evaluator guardrails for the duration of
 * the binding-source reduction. Creating a fresh `StaticEvaluator` at every member or function read silently resets
 * statement/depth/callback budgets and makes observation diverge from the original module-evaluation envelope.
 */
export class RuntimeBindingSourceEvaluationFrame {
  // Frames for different resources can share one evaluator fork. Share only
  // its source lookup and the fact of use, never evaluators or DI sessions.
  private static readonly byFork = new WeakMap<StaticProjectEvaluationResult, {
    sources?: ReadonlyMap<string, EvaluatedProjectSource>;
    executed: boolean;
  }>();

  static executedIn(evaluation: StaticProjectEvaluationResult): boolean {
    return this.byFork.get(evaluation)?.executed === true;
  }

  private readonly fork;
  private readonly evaluatorsByModuleKey = new Map<string, StaticEvaluator>();
  private readonly activationSession: DiProviderActivationSession | null;
  private activeContainer: Container | null = null;

  constructor(
    private readonly evaluation: StaticProjectEvaluationResult,
    activationView: DiProviderActivationView | null = null,
  ) {
    this.activationSession = activationView?.createSession() ?? null;
    const forks = RuntimeBindingSourceEvaluationFrame.byFork;
    this.fork = forks.get(evaluation) ?? { executed: false };
    forks.set(evaluation, this.fork);
  }

  private get sourcesByFileName(): ReadonlyMap<string, EvaluatedProjectSource> {
    if (this.fork.sources) return this.fork.sources;
    const sources = new Map<string, EvaluatedProjectSource>();
    for (const source of this.evaluation.sources) {
      if (!isEvaluatedProjectSource(source)) {
        continue;
      }
      sources.set(normalizeModuleKey(source.sourceFile.fileName), source);
      sources.set(normalizeModuleKey(source.moduleKey), source);
    }
    this.fork.sources = sources;
    return sources;
  }

  /** Runs a source-value read with the DI container visible to cached StaticEvaluator resolve hooks. */
  withActiveContainer<TValue>(
    activeContainer: Container | null,
    read: () => TValue,
  ): TValue {
    const previous = this.activeContainer;
    this.activeContainer = activeContainer;
    try {
      return read();
    } finally {
      this.activeContainer = previous;
    }
  }

  sourceForNode(node: ts.Node): EvaluatedProjectSource | null {
    return this.sourcesByFileName.get(normalizeModuleKey(node.getSourceFile().fileName)) ?? null;
  }

  sourceForValue(value: EvaluationValue): EvaluatedProjectSource | null {
    const sourceFile = value.node?.getSourceFile() ?? null;
    return sourceFile == null
      ? null
      : this.sourcesByFileName.get(normalizeModuleKey(sourceFile.fileName)) ?? null;
  }

  instantiateClassValue(
    source: EvaluatedProjectSource,
    classValue: EvaluationClassValue,
    node: ts.Node,
    argumentValues: readonly EvaluationValue[] = [],
  ): StaticExpressionEvaluationResult {
    return this.evaluatorForSource(source).evaluateClassValueInstantiation(
      classValue,
      source.moduleKey,
      node,
      argumentValues,
    );
  }

  readPropertyValue(
    source: EvaluatedProjectSource,
    receiver: EvaluationValue,
    propertyName: string,
    node: ts.Node,
  ): StaticExpressionEvaluationResult {
    return this.evaluatorForSource(source).evaluatePropertyValue(
      receiver,
      propertyName,
      source.moduleKey,
      node,
    );
  }

  /** Reads a keyed member through the source module evaluator that owns the receiver value. */
  readElementValue(
    source: EvaluatedProjectSource,
    receiver: EvaluationValue,
    argument: EvaluationValue,
    node: ts.Node,
  ): StaticExpressionEvaluationResult {
    return this.evaluatorForSource(source).evaluateElementValue(
      receiver,
      argument,
      source.moduleKey,
      node,
    );
  }

  /** Evaluates the TypeScript expression at an authored source address inside its original module environment. */
  evaluateSourceAddressExpression(
    kernel: KernelStoreReadView,
    sourceAddressHandle: AddressHandle,
  ): StaticExpressionEvaluationResult | null {
    const expression = this.expressionForSourceAddress(kernel, sourceAddressHandle);
    if (expression == null) {
      return null;
    }
    const source = this.sourceForNode(expression);
    if (source == null) {
      return null;
    }
    return this.evaluatorForSource(source).evaluateExpressionInEnvironment(
      expression,
      source.evaluation.environment,
      source.moduleKey,
    );
  }

  callFunctionValue(
    source: EvaluatedProjectSource,
    callee: EvaluationFunctionValue,
    call: ts.Node,
    argumentValues: readonly EvaluationValue[],
    thisValue: EvaluationValue | null = null,
  ): StaticExpressionEvaluationResult {
    return this.evaluatorForSource(source).evaluateFunctionValue(
      callee,
      call,
      source.moduleKey,
      argumentValues,
      thisValue,
    );
  }

  private expressionForSourceAddress(
    kernel: KernelStoreReadView,
    sourceAddressHandle: AddressHandle,
  ): ts.Expression | null {
    return sourceExpressionForSourceAddress(
      kernel,
      sourceAddressHandle,
      (path) => this.sourcesByFileName.get(normalizeModuleKey(path))?.sourceFile ?? null,
    );
  }

  private evaluatorForSource(source: EvaluatedProjectSource): StaticEvaluator {
    this.fork.executed = true;
    const moduleKey = normalizeModuleKey(source.moduleKey);
    let evaluator = this.evaluatorsByModuleKey.get(moduleKey);
    if (evaluator === undefined) {
      const runtimeHost = this.activationSession == null
        ? source.evaluation.runtimeHost
        : this.activationSession.runtimeHostFor(source.evaluation.runtimeHost, () => this.activeContainer);
      evaluator = new StaticEvaluator(source.evaluation.policy, runtimeHost, {
        // Binding-source readers consume values, pressure, and abrupt completion only. Baseline project evaluation
        // already owns invocation topology for configuration/DI/router consumers, so cloning complete receiver graphs
        // for transient template getter and repeat reads adds no evidence at this boundary.
        captureExecutionTopology: false,
      });
      this.evaluatorsByModuleKey.set(moduleKey, evaluator);
    }
    return evaluator;
  }
}
