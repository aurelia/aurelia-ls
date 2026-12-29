import {
  BreakEvaluationCompletion,
  ContinueEvaluationCompletion,
  EvaluationCompletionKind,
  NormalEvaluationCompletion,
  OpenEvaluationCompletion,
  ReturnEvaluationCompletion,
  ThrowEvaluationCompletion,
  type EvaluationCompletion,
} from './completion.js';
import {
  EvaluationBinding,
  LinkedEvaluationExport,
  ModuleEnvironmentRecord,
} from './environment.js';
import {
  type StaticEvaluationRuntimeHost,
  type StaticEvaluationValueMetadataTransfer,
} from './evaluator.js';
import { mapStaticEvaluationExecutionTopologyValues } from './execution-topology.js';
import { StaticModuleEvaluationResult } from './module-evaluation-result.js';
import { EvaluationValueEvidence } from './value-pressure.js';
import {
  evaluationValueBelongsToGraph,
  evaluationValueGraphOwner,
  evaluationValueHasMutableGraph,
  ownEvaluationValue,
  type StaticEvaluationForkLineage,
} from './evaluation-graph.js';
import { bindEvaluationValueLineage } from './value-relation.js';
import { staticLexicalReferences } from './lexical-references.js';
import {
  StaticDataSnapshotDomain,
  createDataSnapshotView,
  dataSnapshotDomainFor,
  dataSnapshotIndex,
  dataSnapshotViewFor,
  readPristineDataSnapshotView,
  type StaticDataSnapshotPool,
  type StaticDataSnapshot,
  type StaticDataSnapshotValue,
  type SnapshotSourceMapping,
} from './data-snapshot.js';
import { staticEvaluationRuntimeHostCanShareSnapshotValue } from './runtime-host.js';
import {
  EvaluationArrayElement,
  EvaluationArrayValue,
  EvaluationBoundaryObjectValue,
  EvaluationClassValue,
  EvaluationFunctionValue,
  EvaluationInstanceValue,
  EvaluationMapEntry,
  EvaluationMapValue,
  EvaluationModuleNamespaceExport,
  EvaluationModuleNamespaceValue,
  EvaluationObjectProperty,
  EvaluationObjectValue,
  EvaluationPromiseSettlement,
  EvaluationPromiseValue,
  EvaluationSetElement,
  EvaluationSetValue,
  EvaluationUnknownValue,
  EvaluationUndefined,
  EvaluationValueKind,
  type EvaluationValue,
} from './values.js';

/** Canonical product host behind a session-bound wrapper, retained so forks remain compositional. */
const sourceRuntimeHostsBySessionHost = new WeakMap<StaticEvaluationRuntimeHost, StaticEvaluationRuntimeHost>();

/** Private to one synchronous ownership traversal, not the lifetime of the
 * fork. Even a second adoption of the same root must start with no proof. */
class NormalizationWalk {
  readonly values = new WeakSet<object>();
  readonly environments = new WeakSet<ModuleEnvironmentRecord>();
  private checked?: Map<StaticDataSnapshotDomain, number>;

  constructor(
    readonly retention: StaticEvaluationGraphRetentionKind,
    private readonly host: StaticEvaluationRuntimeHost,
  ) {}

  pristine(domain: StaticDataSnapshotDomain): boolean {
    const count = domain.independentViewCount;
    if (count == null) return domain.isPristine(this.host);
    if (this.checked?.get(domain) === count) return true;
    if (!domain.isPristine(this.host)) return false;
    (this.checked ??= new Map()).set(domain, count);
    return true;
  }

  beforeImport(): void {
    // transferValueMetadata can change eligibility without a table write.
    this.checked?.clear();
  }
}

/** Graph-preserving mutable analysis session forked from one admitted project-evaluation graph. */
const enum StaticEvaluationGraphRetentionKind {
  External,
  Produced,
}

export type StaticEvaluationCallableEnvironmentPolicy = 'complete' | 'referenced-bindings';

interface DataReservation {
  readonly snapshot: StaticDataSnapshot;
  readonly sources: SnapshotSourceMapping;
  readonly domain: StaticDataSnapshotDomain;
}

// A materialized view and its still-lazy counterpart must name the same source
// in the next fork. The stored snapshot alone cannot distinguish occurrences.
function dataSourceIdentity(value: StaticDataSnapshotValue): object {
  const view = dataSnapshotViewFor(value);
  return view == null ? value : view.sources.identity(view.snapshot);
}

const liveDataSources: SnapshotSourceMapping = {
  identity: snapshot => dataSourceIdentity(snapshot.source),
  read: snapshot => snapshot.source,
  peek: snapshot => snapshot.source,
};

export class StaticEvaluationSessionFork implements StaticEvaluationForkLineage {
  private readonly environments = new WeakMap<ModuleEnvironmentRecord, ModuleEnvironmentRecord>();
  private readonly sourceEnvironments = new WeakMap<ModuleEnvironmentRecord, ModuleEnvironmentRecord>();
  private readonly populatedEnvironments = new WeakSet<ModuleEnvironmentRecord>();
  private readonly populatingEnvironments = new WeakSet<ModuleEnvironmentRecord>();
  private readonly capturedBindings = new WeakSet<EvaluationBinding>();
  private readonly bindings = new WeakMap<EvaluationBinding, EvaluationBinding>();
  private readonly values = new WeakMap<object, EvaluationValue>();
  private readonly sourceValues = new WeakMap<object, EvaluationValue>();
  private readonly populatedClasses = new WeakSet<EvaluationClassValue>();
  private readonly populatingClasses = new WeakSet<EvaluationClassValue>();
  private readonly transferredMetadata = new WeakSet<object>();
  private readonly transferringMetadata = new WeakSet<object>();
  private sessionRuntimeHost: StaticEvaluationRuntimeHost | null = null;
  private readonly metadataTransfer: StaticEvaluationValueMetadataTransfer = {
    forkValue: <TValue extends EvaluationValue>(value: TValue): TValue => this.forkValue(value),
  };

  private readonly sourceRuntimeHost: StaticEvaluationRuntimeHost;
  private readonly dataSnapshotDomain: StaticDataSnapshotDomain;
  private readonly importedDataDomains = new WeakMap<StaticDataSnapshotDomain, StaticDataSnapshotDomain>();
  private readonly dataReservations = new WeakMap<object, DataReservation>();

  constructor(
    runtimeHost: StaticEvaluationRuntimeHost,
    private readonly callableEnvironmentPolicy: StaticEvaluationCallableEnvironmentPolicy = 'complete',
    private readonly dataSnapshots: StaticDataSnapshotPool | null = null,
  ) {
    this.sourceRuntimeHost = sourceRuntimeHostsBySessionHost.get(runtimeHost) ?? runtimeHost;
    this.dataSnapshotDomain = new StaticDataSnapshotDomain(this.sourceRuntimeHost);
  }

  forkModuleEvaluation(source: StaticModuleEvaluationResult): StaticModuleEvaluationResult {
    const runtimeHost = this.forkRuntimeHost(source.runtimeHost);
    return new StaticModuleEvaluationResult(
      source.moduleKey,
      this.forkEnvironment(source.environment),
      this.forkCompletion(source.completion),
      source.openSeams,
      mapStaticEvaluationExecutionTopologyValues(
        source.executionTopology,
        (value) => this.forkValue(value),
        'session-fork.execution',
      ),
      source.policy,
      runtimeHost,
      source.writes,
    );
  }

  forkEnvironment(source: ModuleEnvironmentRecord): ModuleEnvironmentRecord {
    if (source.belongsToGraph(this)) return source;
    const target = this.environmentShell(source);
    this.populateEnvironment(source, target);
    return target;
  }

  sourceEnvironment(environment: ModuleEnvironmentRecord): ModuleEnvironmentRecord | null {
    return this.sourceEnvironments.get(environment) ?? null;
  }

  adoptExport(exported: LinkedEvaluationExport): LinkedEvaluationExport {
    return exported.environment.belongsToGraph(this) ? exported
      : new LinkedEvaluationExport(this.forkBinding(exported.binding), this.environmentShell(exported.environment));
  }

  private forkBinding(source: EvaluationBinding): EvaluationBinding {
    // Immutable locals have no live export cell to share across lexical or namespace views.
    if (!source.mutable && source.importTarget == null) {
      return new EvaluationBinding(source.name, source.bindingKind, false, source.declaration,
        source.state, this.forkValue(source.value), source.openSeams);
    }
    const previous = this.bindings.get(source);
    if (previous != null) return previous;
    const linked = source.importTarget == null ? null : this.forkBinding(source.importTarget);
    const binding = new EvaluationBinding(source.name, source.bindingKind, source.mutable, source.declaration,
      source.state, EvaluationUndefined, source.openSeams, linked);
    // Reserve the cell before a namespace or captured function follows a cycle back into this scope.
    this.bindings.set(source, binding);
    if (linked == null) binding.replaceState(source.state, this.forkValue(source.value), source.openSeams);
    return binding;
  }

  forkValue<TValue extends EvaluationValue>(source: TValue): TValue {
    if (!evaluationValueHasMutableGraph(source)) {
      return source;
    }
    if (evaluationValueBelongsToGraph(source, this)) {
      return source;
    }
    const existing = this.values.get(source);
    if (existing != null) {
      this.transferRuntimeHostMetadata(source, existing);
      return existing as TValue;
    }

    if (source.kind === EvaluationValueKind.Object || source.kind === EvaluationValueKind.Array) {
      const pending = this.dataReservations.get(dataSourceIdentity(source));
      if (pending != null) return this.restoreDataSnapshot(pending) as TValue;
    }

    const recorded = readPristineDataSnapshotView(source, this.sourceRuntimeHost);
    if (recorded != null && staticEvaluationRuntimeHostCanShareSnapshotValue(this.sourceRuntimeHost, source)) {
      let domain = this.importedDataDomains.get(recorded.domain);
      if (domain == null) {
        domain = new StaticDataSnapshotDomain(this.sourceRuntimeHost);
        this.importedDataDomains.set(recorded.domain, domain);
      }
      return this.restoreDataRoot(recorded.snapshot, recorded.sources, domain) as TValue;
    }
    const captured = this.dataSnapshots?.capture(source, this.sourceRuntimeHost);
    if (captured != null) {
      return this.restoreDataRoot(captured, liveDataSources, this.dataSnapshotDomain) as TValue;
    }

    return this.forkMutableValue(source) as TValue;
  }

  private restoreDataRoot(
    snapshot: StaticDataSnapshot,
    sources: SnapshotSourceMapping,
    domain: StaticDataSnapshotDomain,
  ): StaticDataSnapshotValue {
    // Reserve identity before exposing the parent. A child may first be reached
    // through another, still lazy, root. Establish the dependency now, not on get.
    for (const record of dataSnapshotIndex(snapshot).values()) {
      const key = sources.identity(record);
      const first = this.dataReservations.get(key);
      if (first != null) {
        if (first.snapshot !== record) domain.changed();
        else domain.dependsOn(first.domain);
        continue;
      }
      this.dataReservations.set(key, { snapshot: record, sources, domain });
      // A prior ordinary (non-snapshot) copy cannot participate in data sharing.
      const source = sources.peek(record);
      if (source != null && (this.values.has(source) || evaluationValueBelongsToGraph(source, this))) domain.changed();
    }
    return this.restoreDataSnapshot(this.dataReservations.get(sources.identity(snapshot))!);
  }

  private restoreDataSnapshot(reservation: DataReservation): StaticDataSnapshotValue {
    const { snapshot, sources, domain } = reservation;
    const source = sources.read(snapshot);
    if (evaluationValueBelongsToGraph(source, this)) return source;
    const existing = this.values.get(source);
    if (existing != null) {
      const existingDomain = dataSnapshotDomainFor(existing);
      if (existingDomain == null) domain.changed();
      else domain.dependsOn(existingDomain);
      return existing as StaticDataSnapshotValue;
    }

    const identity = (child: StaticDataSnapshot) => this.dataReservations.get(sources.identity(child))!;
    const target = createDataSnapshotView(snapshot, domain, {
      identity,
      read: child => this.restoreDataSnapshot(identity(child)),
      peek: child => {
        const original = sources.peek(child);
        return original == null ? null : this.values.get(original) as StaticDataSnapshotValue | undefined ?? null;
      },
    });
    // The stored state proved metadata absence at capture. A lazy read must not copy later live-source metadata.
    this.bindValue(source, target, false);
    return target;
  }

  sourceValue(value: EvaluationValue): EvaluationValue | null {
    return evaluationValueHasMutableGraph(value)
      ? this.sourceValues.get(value) ?? null
      : null;
  }

  private forkMutableValue(source: EvaluationValue): EvaluationValue {
    switch (source.kind) {
      case EvaluationValueKind.Unknown: {
        if (source.retainedCandidate == null) {
          return source;
        }
        const target = new EvaluationUnknownValue(
          source.reason,
          source.node,
          source.hasOpenSeam,
          this.forkValue(source.retainedCandidate),
        );
        this.bindValue(source, target);
        return target;
      }
      case EvaluationValueKind.Array: {
        const target = new EvaluationArrayValue(
          [],
          source.node,
          source.shape,
        );
        this.bindValue(source, target);
        target.replaceElements(source.elements.map((element) =>
          new EvaluationArrayElement(this.forkValue(element.value), element.expression, element.openSeams, element.runtimeIndex)
        ));
        return target;
      }
      case EvaluationValueKind.Set: {
        const target = new EvaluationSetValue([], source.node, source.shape, source.weak);
        this.bindValue(source, target);
        target.replaceElements(source.elements.map((element) =>
          new EvaluationSetElement(
            this.forkValue(element.value),
            element.expression,
            element.openSeams,
            element.state,
            element.presenceOpenSeams,
          )
        ));
        return target;
      }
      case EvaluationValueKind.Map: {
        const target = new EvaluationMapValue([], source.node, source.shape, source.weak);
        this.bindValue(source, target);
        target.replaceEntries(source.entries.map((entry) => new EvaluationMapEntry(
          this.forkValue(entry.key),
          this.forkValue(entry.value),
          entry.keyExpression,
          entry.valueExpression,
          entry.keyOpenSeams,
          entry.valueOpenSeams,
          entry.state,
          entry.presenceOpenSeams,
        )));
        return target;
      }
      case EvaluationValueKind.Object: {
        const target = new EvaluationObjectValue(
          new Map(),
          source.mayHaveUnknownProperties,
          source.node,
          source.uncertainties,
          source.shapeOpenSeams,
          source.propertyOrderOpenSeams,
        );
        this.bindValue(source, target);
        this.forkProperties(source.properties, target.properties);
        return target;
      }
      case EvaluationValueKind.BoundaryObject: {
        const target = new EvaluationBoundaryObjectValue(
          source.boundaryKind,
          source.path,
          new Map(),
          source.node,
          source.callable,
        );
        this.bindValue(source, target);
        this.forkProperties(source.properties, target.properties);
        return target;
      }
      case EvaluationValueKind.Function: {
        const environment = this.environmentShell(this.moduleEnvironment(source.environment));
        const target = new EvaluationFunctionValue(
          source.declaration,
          environment,
          source.node,
          new Map(),
          source.mayHaveUnknownProperties,
          source.shapeOpenSeams,
          source.propertyOrderOpenSeams,
        );
        this.bindValue(source, target);
        this.populateCallableEnvironment(source, environment);
        this.forkProperties(source.properties, target.properties);
        return target;
      }
      case EvaluationValueKind.Class: {
        const target = this.classShell(source);
        this.populateClass(source, target);
        return target;
      }
      case EvaluationValueKind.Instance: {
        const classValue = this.classShell(source.classValue);
        const target = new EvaluationInstanceValue(
          classValue,
          new Map(),
          source.mayHaveUnknownProperties,
          source.node,
          source.constructionOpenSeams,
          source.shapeOpenSeams,
          source.propertyOrderOpenSeams,
        );
        this.bindValue(source, target);
        this.populateClass(source.classValue, classValue);
        this.forkProperties(source.properties, target.properties);
        return target;
      }
      case EvaluationValueKind.ModuleNamespace: {
        const exportEntries = new Map<string, EvaluationModuleNamespaceExport>();
        const target = new EvaluationModuleNamespaceValue(
          source.moduleKey,
          exportEntries,
          source.mayHaveUnknownExports,
          source.node,
        );
        this.bindValue(source, target);
        for (const [name, entry] of source.exportEntries) {
          exportEntries.set(name, new EvaluationModuleNamespaceExport(
            entry.name,
            entry.binding == null ? this.forkValue(entry.value) : EvaluationUndefined,
            entry.sourceNode,
            entry.openSeams,
            entry.binding == null ? null : this.forkBinding(entry.binding),
          ));
        }
        return target;
      }
      case EvaluationValueKind.Promise: {
        const target = EvaluationPromiseValue.forkShell(source.node);
        this.bindValue(source, target);
        target.completeFork(new EvaluationPromiseSettlement(
          source.settlement.kind,
          new EvaluationValueEvidence(
            this.forkValue(source.settlement.evidence.value),
            source.settlement.evidence.openSeams,
          ),
        ));
        return target;
      }
      default:
        return source;
    }
  }

  private environmentShell(source: ModuleEnvironmentRecord): ModuleEnvironmentRecord {
    if (source.belongsToGraph(this)) {
      return source;
    }
    let target = this.environments.get(source);
    if (target == null) {
      target = new ModuleEnvironmentRecord(
        source.moduleKey,
        source.outer == null ? null : this.environmentShell(source.outer),
      );
      this.environments.set(source, target);
      this.sourceEnvironments.set(target, source);
      target.adoptGraphOwner(this);
    }
    return target;
  }

  private populateEnvironment(source: ModuleEnvironmentRecord, target: ModuleEnvironmentRecord): void {
    if (this.populatedEnvironments.has(source) || this.populatingEnvironments.has(source)) {
      return;
    }
    this.populatingEnvironments.add(source);
    try {
      if (source.outer != null && target.outer != null) {
        this.populateEnvironment(source.outer, target.outer);
      }
      for (const binding of source.readBindings()) {
        target.installBinding(this.forkBinding(binding));
      }
      this.populatedEnvironments.add(source);
    } finally {
      this.populatingEnvironments.delete(source);
    }
  }

  private populateCallableEnvironment(
    source: EvaluationFunctionValue | EvaluationClassValue,
    target: ModuleEnvironmentRecord,
  ): void {
    if (this.callableEnvironmentPolicy === 'complete') {
      this.populateEnvironment(source.environment, target);
      return;
    }
    const references = staticLexicalReferences(source.declaration);
    if (references.requiresCompleteEnvironment) {
      this.populateEnvironment(source.environment, target);
      return;
    }
    // Each callable can add captures to the same lexical shell. Retain the exact owning cell before descending so
    // mutually recursive functions and aliases do not repeatedly populate it or flatten lexical shadowing.
    for (const name of references.names) {
      let environment: ModuleEnvironmentRecord | null = source.environment;
      while (environment != null) {
        const binding = environment.readOwnBinding(name);
        if (binding != null) {
          if (!this.capturedBindings.has(binding)) {
            this.capturedBindings.add(binding);
            this.environmentShell(environment).installBinding(this.forkBinding(binding));
          }
          break;
        }
        environment = environment.outer;
      }
    }
  }

  private forkProperties(
    source: ReadonlyMap<string, EvaluationObjectProperty>,
    target: Map<string, EvaluationObjectProperty>,
  ): void {
    for (const [name, property] of source) {
      target.set(name, new EvaluationObjectProperty(
        property.name,
        this.forkValue(property.value),
        property.node,
        property.state,
        property.openSeams,
        property.presence,
        property.presenceOpenSeams,
      ));
    }
  }

  private classShell(source: EvaluationClassValue): EvaluationClassValue {
    const existing = this.values.get(source);
    if (existing != null) {
      if (existing.kind !== EvaluationValueKind.Class) {
        throw new Error('Static evaluation session mapped a class source to a non-class value.');
      }
      return existing;
    }
    const environment = this.environmentShell(this.moduleEnvironment(source.environment));
    const target = new EvaluationClassValue(
      source.declaration,
      environment,
      source.node,
      new Map(),
      source.mayHaveUnknownProperties,
      source.shapeOpenSeams,
      source.propertyOrderOpenSeams,
      source.baseClass == null ? null : this.classShell(source.baseClass),
    );
    this.bindValue(source, target);
    return target;
  }

  private populateClass(source: EvaluationClassValue, target: EvaluationClassValue): void {
    if (this.populatedClasses.has(source) || this.populatingClasses.has(source)) {
      return;
    }
    this.populatingClasses.add(source);
    try {
      this.populateCallableEnvironment(source, target.environment);
      if (source.baseClass != null && target.baseClass != null) {
        this.populateClass(source.baseClass, target.baseClass);
      }
      this.forkProperties(source.properties, target.properties);
      this.populatedClasses.add(source);
    } finally {
      this.populatingClasses.delete(source);
    }
  }

  private bindValue(source: EvaluationValue, target: EvaluationValue, transferMetadata = true): void {
    this.values.set(source, target);
    this.sourceValues.set(target, source);
    bindEvaluationValueLineage(source, target);
    ownEvaluationValue(target, this);
    if (transferMetadata) this.transferRuntimeHostMetadata(source, target);
    else this.transferredMetadata.add(source);
  }

  private moduleEnvironment(
    environment: EvaluationFunctionValue['environment'],
  ): ModuleEnvironmentRecord {
    return environment;
  }

  private forkCompletion(completion: EvaluationCompletion): EvaluationCompletion {
    switch (completion.kind) {
      case EvaluationCompletionKind.Normal:
        return new NormalEvaluationCompletion(this.forkValue(completion.value));
      case EvaluationCompletionKind.Return:
        return new ReturnEvaluationCompletion(this.forkValue(completion.value), completion.openSeams);
      case EvaluationCompletionKind.Throw:
        return new ThrowEvaluationCompletion(this.forkValue(completion.value), completion.openSeams);
      case EvaluationCompletionKind.Break:
        return new BreakEvaluationCompletion(completion.label);
      case EvaluationCompletionKind.Continue:
        return new ContinueEvaluationCompletion(completion.label);
      case EvaluationCompletionKind.Open:
        return new OpenEvaluationCompletion(completion.summary);
    }
  }

  forkRuntimeHost(host: StaticEvaluationRuntimeHost): StaticEvaluationRuntimeHost {
    const sourceHost = sourceRuntimeHostsBySessionHost.get(host) ?? host;
    if (sourceHost !== this.sourceRuntimeHost) {
      throw new Error('Static evaluation session cannot combine values from different runtime hosts.');
    }
    if (this.sessionRuntimeHost != null) {
      return this.sessionRuntimeHost;
    }
    const sessionHost: StaticEvaluationRuntimeHost = {
      ...sourceHost,
      evaluationValueGraph: this,
    };
    sourceRuntimeHostsBySessionHost.set(sessionHost, sourceHost);
    this.sessionRuntimeHost = sessionHost;
    return sessionHost;
  }

  private transferRuntimeHostMetadata(source: EvaluationValue, target: EvaluationValue): void {
    if (this.transferredMetadata.has(source) || this.transferringMetadata.has(source)) {
      return;
    }
    this.transferringMetadata.add(source);
    try {
      this.sourceRuntimeHost.transferValueMetadata?.(source, target, this.metadataTransfer);
      this.transferredMetadata.add(source);
    } finally {
      this.transferringMetadata.delete(source);
    }
  }

  private forkNullableValue(value: EvaluationValue | null): EvaluationValue | null {
    return value == null ? null : this.forkValue(value);
  }

  private adoptNullableExternal(value: EvaluationValue | null): EvaluationValue | null {
    return value == null ? null : this.adoptExternal(value);
  }

  adoptExternal<TValue extends EvaluationValue>(value: TValue): TValue {
    if (!evaluationValueHasMutableGraph(value)) {
      return value;
    }
    const mapped = this.values.get(value);
    const retained = (mapped ?? value) as TValue;
    if (!evaluationValueBelongsToGraph(retained, this)) {
      return this.forkValue(value);
    }
    return this.normalizeRetainedValue(
      retained,
      new NormalizationWalk(StaticEvaluationGraphRetentionKind.External, this.sourceRuntimeHost),
    );
  }

  retainProduced<TValue extends EvaluationValue>(value: TValue): TValue {
    if (!evaluationValueHasMutableGraph(value)) {
      return value;
    }
    const owner = evaluationValueGraphOwner(value);
    if (owner != null && owner !== this) {
      throw new Error('Evaluator produced a value already owned by another mutable graph.');
    }
    // Values already owned by this session have crossed the produced-value boundary before. Evaluator-local writes
    // retain or adopt their inputs before installing them, so walking that complete reachable graph again cannot add
    // ownership information. External runtime-host writes use adoptExternal/reconcileEnvironmentAfterExternal, whose
    // full normalization remains the boundary that repairs foreign children introduced outside the evaluator.
    if (owner === this) {
      return value;
    }
    return this.normalizeRetainedValue(
      value,
      new NormalizationWalk(StaticEvaluationGraphRetentionKind.Produced, this.sourceRuntimeHost),
    );
  }

  retainEnvironment(environment: ModuleEnvironmentRecord): void {
    const owner = environment.readGraphOwner();
    if (owner != null && owner !== this) {
      throw new Error(`Evaluation environment ${environment.moduleKey} belongs to another mutable graph.`);
    }
    if (owner == null) {
      environment.adoptGraphOwner(this);
    }
    this.normalizeEnvironment(
      environment,
      new NormalizationWalk(StaticEvaluationGraphRetentionKind.Produced, this.sourceRuntimeHost),
    );
  }

  reconcileEnvironmentAfterExternal(environment: ModuleEnvironmentRecord): void {
    if (environment.readGraphOwner() !== this) {
      throw new Error(`External evaluation environment ${environment.moduleKey} is not owned by this mutable graph.`);
    }
    this.normalizeEnvironment(
      environment,
      new NormalizationWalk(StaticEvaluationGraphRetentionKind.External, this.sourceRuntimeHost),
    );
  }

  private normalizeRetainedValue<TValue extends EvaluationValue>(
    value: TValue,
    walk: NormalizationWalk,
  ): TValue {
    if (!evaluationValueHasMutableGraph(value)) {
      return value;
    }
    const mapped = this.values.get(value);
    const retained = (mapped ?? value) as TValue;
    if (
      walk.retention === StaticEvaluationGraphRetentionKind.Produced
      && evaluationValueBelongsToGraph(retained, this)
    ) {
      return retained;
    }
    if (mapped != null) {
      return this.normalizeRetainedValue(mapped, walk) as TValue;
    }
    const owner = evaluationValueGraphOwner(value);
    if (owner !== this) {
      if (walk.retention === StaticEvaluationGraphRetentionKind.External || owner != null) {
        walk.beforeImport();
        return this.forkValue(value);
      }
      ownEvaluationValue(value, this);
    }
    if (walk.values.has(value)) {
      return value;
    }
    // Pristine shared data has no foreign mutable children: each child is adopted lazily by this same fork.
    const domain = dataSnapshotDomainFor(value);
    if (domain && (this.sourceValues.has(value) ? walk.pristine(domain) : domain.isPristine(this.sourceRuntimeHost))) {
      return value;
    }
    walk.values.add(value);
    switch (value.kind) {
      case EvaluationValueKind.Unknown:
        if (
          value.retainedCandidate != null
          && this.normalizeRetainedValue(value.retainedCandidate, walk) !== value.retainedCandidate
        ) {
          throw new Error('Owned unknown value retained a candidate from another mutable graph.');
        }
        break;
      case EvaluationValueKind.Array:
        for (let index = 0; index < value.elements.length; index += 1) {
          const element = value.elements[index]!;
          const retained = this.normalizeRetainedValue(element.value, walk);
          if (retained !== element.value) {
            value.elements[index] = new EvaluationArrayElement(
              retained,
              element.expression,
              element.openSeams,
              element.runtimeIndex,
            );
          }
        }
        break;
      case EvaluationValueKind.Set:
        for (let index = 0; index < value.elements.length; index += 1) {
          const element = value.elements[index]!;
          const retained = this.normalizeRetainedValue(element.value, walk);
          if (retained !== element.value) {
            value.elements[index] = new EvaluationSetElement(
              retained,
              element.expression,
              element.openSeams,
              element.state,
              element.presenceOpenSeams,
            );
          }
        }
        break;
      case EvaluationValueKind.Map:
        for (let index = 0; index < value.entries.length; index += 1) {
          const entry = value.entries[index]!;
          const key = this.normalizeRetainedValue(entry.key, walk);
          const entryValue = this.normalizeRetainedValue(entry.value, walk);
          if (key !== entry.key || entryValue !== entry.value) {
            value.entries[index] = new EvaluationMapEntry(
              key,
              entryValue,
              entry.keyExpression,
              entry.valueExpression,
              entry.keyOpenSeams,
              entry.valueOpenSeams,
              entry.state,
              entry.presenceOpenSeams,
            );
          }
        }
        break;
      case EvaluationValueKind.Object:
      case EvaluationValueKind.BoundaryObject:
        this.normalizeProperties(value.properties, walk);
        break;
      case EvaluationValueKind.Function:
      case EvaluationValueKind.Class:
        this.normalizeEnvironment(value.environment, walk);
        this.normalizeProperties(value.properties, walk);
        break;
      case EvaluationValueKind.Instance: {
        const classValue = this.normalizeRetainedValue(value.classValue, walk);
        if (classValue !== value.classValue) {
          throw new Error('Owned instance retained a class from another mutable graph.');
        }
        this.normalizeProperties(value.properties, walk);
        break;
      }
      case EvaluationValueKind.ModuleNamespace:
        for (const [name, exported] of value.exportEntries) {
          if (this.normalizeRetainedValue(exported.value, walk) !== exported.value) {
            throw new Error(`Owned module namespace export ${name} retained another mutable graph.`);
          }
        }
        break;
      case EvaluationValueKind.Promise:
        if (
          this.normalizeRetainedValue(value.settlement.evidence.value, walk)
          !== value.settlement.evidence.value
        ) {
          throw new Error('Owned Promise retained a settlement value from another mutable graph.');
        }
        break;
    }
    return value;
  }

  private normalizeEnvironment(
    environment: ModuleEnvironmentRecord,
    walk: NormalizationWalk,
  ): void {
    if (walk.environments.has(environment)) {
      return;
    }
    const owner = environment.readGraphOwner();
    if (walk.retention === StaticEvaluationGraphRetentionKind.Produced && owner === this) {
      return;
    }
    if (owner == null && walk.retention === StaticEvaluationGraphRetentionKind.Produced) {
      environment.adoptGraphOwner(this);
    } else if (owner !== this) {
      throw new Error(`Owned value captured environment ${environment.moduleKey} from another mutable graph.`);
    }
    walk.environments.add(environment);
    if (environment.outer != null) {
      this.normalizeEnvironment(environment.outer, walk);
    }
    for (const binding of environment.readBindings()) {
      const value = this.normalizeRetainedValue(binding.value, walk);
      if (value !== binding.value) binding.replaceState(binding.state, value, binding.openSeams);
    }
  }

  private normalizeProperties(
    properties: Map<string, EvaluationObjectProperty>,
    walk: NormalizationWalk,
  ): void {
    for (const [name, property] of properties) {
      const value = this.normalizeRetainedValue(property.value, walk);
      if (value !== property.value) {
        properties.set(name, new EvaluationObjectProperty(
          property.name,
          value,
          property.node,
          property.state,
          property.openSeams,
          property.presence,
          property.presenceOpenSeams,
        ));
      }
    }
  }
}
