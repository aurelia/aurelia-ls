import {
  EvaluationBinding,
  EvaluationBindingState,
  ModuleEnvironmentRecord,
} from './environment.js';
import type { StaticEvaluationSessionFork } from './evaluation-session.js';
import type { StaticEvaluationValueGraph } from './evaluation-graph.js';
import {
  mapStaticEvaluationExecutionTopologyValues,
  type StaticEvaluationExecutionTopology,
} from './execution-topology.js';
import { evaluationEnumerableOwnPropertyNames } from './enumerable-own-properties.js';
import { representativeEvaluationValues } from './representative-values.js';
import {
  compactEvaluationOpenSeams,
  evaluationOpenSeamSetsEqual,
  type EvaluationOpenSeam,
} from './seams.js';
import {
  EvaluationArrayElement,
  EvaluationArrayShape,
  type EvaluationArrayUncertainty,
  EvaluationArrayUncertaintyKind,
  EvaluationArrayValue,
  type EvaluationBoundaryKind,
  EvaluationBoundaryObjectValue,
  EvaluationClassValue,
  EvaluationFunctionValue,
  EvaluationInstanceValue,
  EvaluationKeyedCollectionEntryState as EntryState,
  EvaluationKeyedCollectionShape,
  EvaluationMapEntry,
  EvaluationMapValue,
  EvaluationObjectProperty,
  EvaluationObjectPropertyPresence,
  EvaluationObjectPropertyState,
  EvaluationObjectValue,
  EvaluationSetElement,
  EvaluationSetValue,
  type EvaluationUnknownValue,
  EvaluationValueKind,
  mergeEvaluationArrayUncertainties,
  mergeEvaluationObjectUncertainties,
  type EvaluationValue,
} from './values.js';
import {
  EvaluationKeyedAlternativeKeys,
  EvaluationValueRelationKind,
  bindEvaluationValueJoin,
  evaluationSameValueDecision,
  evaluationSameValueZeroDecision,
} from './value-relation.js';

export class StaticEvaluationBranchJoinResult {
  readonly openSeams: readonly EvaluationOpenSeam[];

  constructor(
    readonly value: EvaluationValue,
    openSeams: readonly EvaluationOpenSeam[],
    readonly leftExecutionTopology: StaticEvaluationExecutionTopology,
    readonly rightExecutionTopology: StaticEvaluationExecutionTopology,
  ) {
    this.openSeams = compactEvaluationOpenSeams(openSeams);
  }
}

export interface StaticEvaluationBranchJoinInput {
  readonly environment: ModuleEnvironmentRecord;
  readonly leftEnvironment: ModuleEnvironmentRecord;
  readonly rightEnvironment: ModuleEnvironmentRecord;
  readonly leftGraph: StaticEvaluationSessionFork;
  readonly rightGraph: StaticEvaluationSessionFork;
  readonly leftValue: EvaluationValue;
  readonly rightValue: EvaluationValue;
  readonly leftOpenSeams: readonly EvaluationOpenSeam[];
  readonly rightOpenSeams: readonly EvaluationOpenSeam[];
  readonly leftExecutionTopology: StaticEvaluationExecutionTopology;
  readonly rightExecutionTopology: StaticEvaluationExecutionTopology;
  readonly branchSeam: EvaluationOpenSeam;
  readonly path: string;
  readonly sourceLabel: string | null;
  readonly sourceBoundaryKind: EvaluationBoundaryKind | null;
  readonly targetGraph: StaticEvaluationValueGraph | null;
}

/** Join two graph-isolated finite execution lanes and commit only after the complete plan closes. */
export function joinStaticEvaluationBranches(
  input: StaticEvaluationBranchJoinInput,
): StaticEvaluationBranchJoinResult | null {
  try {
    return new StaticEvaluationBranchJoiner(input).join();
  } catch (error) {
    if (error instanceof StaticEvaluationBranchJoinUnsupported) {
      return null;
    }
    throw error;
  }
}

class StaticEvaluationBranchJoinUnsupported extends Error {}

class StaticEvaluationBranchJoiner {
  private readonly valuePairs = new WeakMap<object, WeakMap<object, EvaluationValue>>();
  private readonly environmentPairs = new WeakMap<ModuleEnvironmentRecord, WeakMap<ModuleEnvironmentRecord, ModuleEnvironmentRecord>>();
  private readonly populatedEnvironments = new WeakSet<ModuleEnvironmentRecord>();
  private readonly populatedClasses = new WeakSet<EvaluationClassValue>();
  private readonly newValues = new Set<EvaluationValue>();
  private readonly commitOperations: Array<() => void> = [];

  constructor(private readonly input: StaticEvaluationBranchJoinInput) {}

  join(): StaticEvaluationBranchJoinResult {
    const environment = this.environmentShell(this.input.leftEnvironment, this.input.rightEnvironment);
    if (environment !== this.input.environment) {
      throw new StaticEvaluationBranchJoinUnsupported('Sibling branch environments did not share one baseline.');
    }
    this.populateEnvironment(this.input.leftEnvironment, this.input.rightEnvironment, environment);
    const value = this.joinValue(this.input.leftValue, this.input.rightValue, this.input.path);
    const leftExecutionTopology = mapStaticEvaluationExecutionTopologyValues(
      this.input.leftExecutionTopology,
      (candidate, path) => this.projectSingleLaneValue(candidate, 'left', path),
      `${this.input.path}.execution.left`,
    );
    const rightExecutionTopology = mapStaticEvaluationExecutionTopologyValues(
      this.input.rightExecutionTopology,
      (candidate, path) => this.projectSingleLaneValue(candidate, 'right', path),
      `${this.input.path}.execution.right`,
    );

    for (const created of this.newValues) {
      this.input.targetGraph?.retainProduced(created);
    }
    for (const commit of this.commitOperations) {
      commit();
    }
    return new StaticEvaluationBranchJoinResult(value, [
      ...this.input.leftOpenSeams,
      ...this.input.rightOpenSeams,
      ...(evaluationOpenSeamSetsEqual(this.input.leftOpenSeams, this.input.rightOpenSeams)
        ? []
        : [this.input.branchSeam]),
    ], leftExecutionTopology, rightExecutionTopology);
  }

  private joinValue(left: EvaluationValue, right: EvaluationValue, path: string): EvaluationValue {
    const cached = this.readValuePair(left, right);
    if (cached != null) {
      return cached;
    }

    if (left === right && !isMutableEvaluationValue(left)) {
      return left;
    }
    const same = evaluationSameValueDecision(left, right);
    if (same === EvaluationValueRelationKind.Match && !isMutableEvaluationValue(left)) {
      return left;
    }
    if (left.kind !== right.kind) {
      return this.representative(left, right, path);
    }

    switch (left.kind) {
      case EvaluationValueKind.Unknown:
        return right.kind === EvaluationValueKind.Unknown
          ? this.joinUnknown(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Array:
        return right.kind === EvaluationValueKind.Array
          ? this.joinArray(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Set:
        return right.kind === EvaluationValueKind.Set
          ? this.joinSet(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Map:
        return right.kind === EvaluationValueKind.Map
          ? this.joinMap(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Object:
        return right.kind === EvaluationValueKind.Object
          ? this.joinObject(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.BoundaryObject:
        return right.kind === EvaluationValueKind.BoundaryObject
          ? this.joinBoundaryObject(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Function:
        return right.kind === EvaluationValueKind.Function
          ? this.joinFunction(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Class:
        return right.kind === EvaluationValueKind.Class
          ? this.joinClass(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.Instance:
        return right.kind === EvaluationValueKind.Instance
          ? this.joinInstance(left, right, path)
          : this.representative(left, right, path);
      case EvaluationValueKind.ModuleNamespace:
      case EvaluationValueKind.Promise:
        return this.joinImmutableCarrierEdges(left, right, path);
      default:
        return this.representative(left, right, path);
    }
  }

  private joinUnknown(
    left: EvaluationUnknownValue,
    right: EvaluationUnknownValue,
    path: string,
  ): EvaluationValue {
    const target = this.commonSourceValue(left, right);
    if (target?.kind !== EvaluationValueKind.Unknown) {
      return this.representative(left, right, path);
    }
    this.writeValuePair(left, right, target);
    if (left.retainedCandidate != null && right.retainedCandidate != null) {
      this.joinValue(left.retainedCandidate, right.retainedCandidate, `${path}.candidate`);
    }
    return target;
  }

  private joinArray(
    left: EvaluationArrayValue,
    right: EvaluationArrayValue,
    path: string,
  ): EvaluationArrayValue {
    const common = this.commonSourceValue(left, right);
    const target = common?.kind === EvaluationValueKind.Array
      ? common
      : this.createdValue(left, right, new EvaluationArrayValue([], left.node));
    this.writeValuePair(left, right, target);

    const leftByIndex = new Map(left.elements.map((element) => [element.runtimeIndex, element]));
    const rightByIndex = new Map(right.elements.map((element) => [element.runtimeIndex, element]));
    const commonIndices = [...leftByIndex.keys()]
      .filter((index): index is number => index != null && rightByIndex.has(index))
      .sort((a, b) => a - b);
    const elements = commonIndices.map((index) => {
      const leftElement = leftByIndex.get(index)!;
      const rightElement = rightByIndex.get(index)!;
      return new EvaluationArrayElement(
        this.joinValue(leftElement.value, rightElement.value, `${path}[${index}]`),
        sameReference(leftElement.expression, rightElement.expression),
        [
          ...leftElement.openSeams,
          ...rightElement.openSeams,
          ...(leftElement.expression === rightElement.expression
            && evaluationOpenSeamSetsEqual(leftElement.openSeams, rightElement.openSeams)
            && sameEvaluationAlternativeValue(leftElement.value, rightElement.value)
            ? []
            : [this.input.branchSeam]),
        ],
        index,
      );
    });
    const exactLength = left.exactLength === right.exactLength ? left.exactLength : null;
    const membershipPositionsMatch = sameArrayElementPositions(left.elements, right.elements, false);
    const orderPositionsMatch = sameArrayElementPositions(left.elements, right.elements, true);
    const uncertaintySetsMatch = sameArrayUncertaintySets(left.uncertainties, right.uncertainties);
    const hasExactElements = exactLength != null
      && left.shape.hasExactElements
      && right.shape.hasExactElements
      && membershipPositionsMatch;
    const hasExactOrder = hasExactElements
      && left.shape.hasExactOrder
      && right.shape.hasExactOrder
      && orderPositionsMatch;
    const extentDiffers = left.exactLength !== right.exactLength
      || !evaluationOpenSeamSetsEqual(left.extentOpenSeams, right.extentOpenSeams);
    const membershipDiffers = left.exactLength !== right.exactLength
      || left.shape.hasExactElements !== right.shape.hasExactElements
      || !membershipPositionsMatch
      || !uncertaintySetsMatch
      || !evaluationOpenSeamSetsEqual(left.elementOpenSeams, right.elementOpenSeams);
    const orderDiffers = left.shape.hasExactOrder !== right.shape.hasExactOrder
      || !orderPositionsMatch
      || !uncertaintySetsMatch
      || !evaluationOpenSeamSetsEqual(left.orderOpenSeams, right.orderOpenSeams);
    const shape = EvaluationArrayShape.from({
      exactLength,
      hasExactElements,
      hasExactOrder,
      uncertainties: mergeEvaluationArrayUncertainties(
        left,
        right,
        extentDiffers || membershipDiffers || orderDiffers ? [{
          kind: EvaluationArrayUncertaintyKind.ConditionalBranch,
          node: this.input.branchSeam.node,
          boundaryKind: this.input.sourceBoundaryKind ?? undefined,
          boundaryPath: this.input.sourceLabel ?? this.input.path,
        }] : [],
      ),
      extentOpenSeams: [
        ...left.extentOpenSeams,
        ...right.extentOpenSeams,
        ...(extentDiffers ? [this.input.branchSeam] : []),
      ],
      elementOpenSeams: [
        ...left.elementOpenSeams,
        ...right.elementOpenSeams,
        ...(membershipDiffers ? [this.input.branchSeam] : []),
      ],
      orderOpenSeams: [
        ...left.orderOpenSeams,
        ...right.orderOpenSeams,
        ...(orderDiffers ? [this.input.branchSeam] : []),
      ],
    });
    this.publish(
      common == null,
      () => target.replaceElements(elements, shape),
      () => target.replaceElements(elements, shape),
    );
    return target;
  }

  private joinObject(
    left: EvaluationObjectValue,
    right: EvaluationObjectValue,
    path: string,
  ): EvaluationObjectValue {
    const common = this.commonSourceValue(left, right);
    const propertyOrderOpenSeams = this.joinedPropertyOrderOpenSeams(left, right);
    const target = common?.kind === EvaluationValueKind.Object
      ? common
      : this.createdValue(left, right, new EvaluationObjectValue(
          new Map(),
          left.mayHaveUnknownProperties || right.mayHaveUnknownProperties,
          sameReference(left.node, right.node),
          mergeEvaluationObjectUncertainties(left, right),
          [...left.shapeOpenSeams, ...right.shapeOpenSeams],
          propertyOrderOpenSeams,
        ));
    this.writeValuePair(left, right, target);
    const properties = this.joinProperties(left.properties, right.properties, path);
    const mayHaveUnknownProperties = left.mayHaveUnknownProperties || right.mayHaveUnknownProperties;
    const shapeOpenSeams = this.joinedPropertyShapeOpenSeams(left, right);
    this.publish(common == null, () => {
      replaceProperties(target.properties, properties);
      target.mayHaveUnknownProperties = mayHaveUnknownProperties;
      target.retainShapeOpenSeams(shapeOpenSeams);
      target.retainPropertyOrderOpenSeams(propertyOrderOpenSeams);
    });
    return target;
  }

  private joinBoundaryObject(
    left: EvaluationBoundaryObjectValue,
    right: EvaluationBoundaryObjectValue,
    path: string,
  ): EvaluationValue {
    if (left.boundaryKind !== right.boundaryKind || left.path !== right.path || left.callable !== right.callable) {
      return this.representative(left, right, path);
    }
    const common = this.commonSourceValue(left, right);
    const target = common?.kind === EvaluationValueKind.BoundaryObject
      ? common
      : this.createdValue(left, right, new EvaluationBoundaryObjectValue(
          left.boundaryKind,
          left.path,
          new Map(),
          sameReference(left.node, right.node),
          left.callable,
        ));
    this.writeValuePair(left, right, target);
    const properties = this.joinProperties(left.properties, right.properties, path);
    this.publish(common == null, () => replaceProperties(target.properties, properties));
    return target;
  }

  private joinFunction(
    left: EvaluationFunctionValue,
    right: EvaluationFunctionValue,
    path: string,
  ): EvaluationValue {
    if (left.declaration !== right.declaration) {
      return this.representative(left, right, path);
    }
    const common = this.commonSourceValue(left, right);
    const environment = this.environmentShell(left.environment, right.environment);
    const mayHaveUnknownProperties = left.mayHaveUnknownProperties || right.mayHaveUnknownProperties;
    const shapeOpenSeams = this.joinedPropertyShapeOpenSeams(left, right);
    const propertyOrderOpenSeams = this.joinedPropertyOrderOpenSeams(left, right);
    const target = common?.kind === EvaluationValueKind.Function
      ? common
      : this.createdValue(left, right, new EvaluationFunctionValue(
          left.declaration,
          environment,
          sameReference(left.node, right.node),
          new Map(),
          mayHaveUnknownProperties,
          shapeOpenSeams,
          propertyOrderOpenSeams,
        ));
    this.writeValuePair(left, right, target);
    this.populateEnvironment(left.environment, right.environment, environment);
    const properties = this.joinProperties(left.properties, right.properties, path);
    this.publish(common == null, () => {
      replaceProperties(target.properties, properties);
      target.mayHaveUnknownProperties = mayHaveUnknownProperties;
      target.retainShapeOpenSeams(shapeOpenSeams);
      target.retainPropertyOrderOpenSeams(propertyOrderOpenSeams);
    });
    return target;
  }

  private joinClass(
    left: EvaluationClassValue,
    right: EvaluationClassValue,
    path: string,
  ): EvaluationValue {
    if (left.declaration !== right.declaration) {
      return this.representative(left, right, path);
    }
    const target = this.classShell(left, right);
    this.populateClass(left, right, target, path);
    return target;
  }

  private joinInstance(
    left: EvaluationInstanceValue,
    right: EvaluationInstanceValue,
    path: string,
  ): EvaluationValue {
    if (left.classValue.declaration !== right.classValue.declaration) {
      return this.representative(left, right, path);
    }
    const classValue = this.classShell(left.classValue, right.classValue);
    const common = this.commonSourceValue(left, right);
    const propertyOrderOpenSeams = this.joinedPropertyOrderOpenSeams(left, right);
    const target = common?.kind === EvaluationValueKind.Instance
      ? common
      : this.createdValue(left, right, new EvaluationInstanceValue(
          classValue,
          new Map(),
          left.mayHaveUnknownProperties || right.mayHaveUnknownProperties,
          sameReference(left.node, right.node),
          [...left.constructionOpenSeams, ...right.constructionOpenSeams],
          [...left.shapeOpenSeams, ...right.shapeOpenSeams],
          propertyOrderOpenSeams,
        ));
    this.writeValuePair(left, right, target);
    this.populateClass(left.classValue, right.classValue, classValue, `${path}.constructor`);
    const properties = this.joinProperties(left.properties, right.properties, path);
    this.publish(common == null, () => {
      replaceProperties(target.properties, properties);
      target.mayHaveUnknownProperties = left.mayHaveUnknownProperties || right.mayHaveUnknownProperties;
      target.retainConstructionOpenSeams([
        ...left.constructionOpenSeams,
        ...right.constructionOpenSeams,
      ]);
      target.retainShapeOpenSeams([
        ...this.joinedPropertyShapeOpenSeams(left, right),
      ]);
      target.retainPropertyOrderOpenSeams(propertyOrderOpenSeams);
    });
    return target;
  }

  private classShell(
    left: EvaluationClassValue,
    right: EvaluationClassValue,
  ): EvaluationClassValue {
    const cached = this.readValuePair(left, right);
    if (cached != null) {
      if (cached.kind !== EvaluationValueKind.Class) {
        throw new StaticEvaluationBranchJoinUnsupported('Sibling class identities mapped to a non-class carrier.');
      }
      return cached;
    }
    const common = this.commonSourceValue(left, right);
    const environment = this.environmentShell(left.environment, right.environment);
    const target = common?.kind === EvaluationValueKind.Class
      ? common
      : this.createdValue(left, right, new EvaluationClassValue(
          left.declaration,
          environment,
          sameReference(left.node, right.node),
          new Map(),
          false,
          [],
          [],
          sameReference(left.baseClass, right.baseClass),
        ));
    this.writeValuePair(left, right, target);
    return target;
  }

  private populateClass(
    left: EvaluationClassValue,
    right: EvaluationClassValue,
    target: EvaluationClassValue,
    path: string,
  ): void {
    if (this.populatedClasses.has(target)) {
      return;
    }
    this.populatedClasses.add(target);
    this.populateEnvironment(left.environment, right.environment, target.environment);
    const properties = this.joinProperties(left.properties, right.properties, path);
    const mayHaveUnknownProperties = left.mayHaveUnknownProperties || right.mayHaveUnknownProperties;
    const shapeOpenSeams = this.joinedPropertyShapeOpenSeams(left, right);
    const propertyOrderOpenSeams = this.joinedPropertyOrderOpenSeams(left, right);
    this.publish(this.newValues.has(target), () => {
      replaceProperties(target.properties, properties);
      target.mayHaveUnknownProperties = mayHaveUnknownProperties;
      target.retainShapeOpenSeams(shapeOpenSeams);
      target.retainPropertyOrderOpenSeams(propertyOrderOpenSeams);
    });
  }

  private joinImmutableCarrierEdges(
    left: EvaluationValue,
    right: EvaluationValue,
    path: string,
  ): EvaluationValue {
    const common = this.commonSourceValue(left, right);
    if (common == null || common.kind !== left.kind) {
      return this.representative(left, right, path);
    }
    this.writeValuePair(left, right, common);
    if (left.kind === EvaluationValueKind.ModuleNamespace && right.kind === EvaluationValueKind.ModuleNamespace) {
      for (const [name, leftExport] of left.exportEntries) {
        const rightExport = right.exportEntries.get(name);
        if (rightExport != null) {
          this.joinValue(leftExport.value, rightExport.value, `${path}.${name}`);
        }
      }
    } else if (left.kind === EvaluationValueKind.Promise && right.kind === EvaluationValueKind.Promise) {
      if (left.settlement.kind === right.settlement.kind) {
        this.joinValue(
          left.settlement.evidence.value,
          right.settlement.evidence.value,
          `${path}.settlement`,
        );
      }
    }
    return common;
  }

  private joinProperties(
    left: ReadonlyMap<string, EvaluationObjectProperty>,
    right: ReadonlyMap<string, EvaluationObjectProperty>,
    path: string,
  ): Map<string, EvaluationObjectProperty> {
    const result = new Map<string, EvaluationObjectProperty>();
    const names = [...new Set([...left.keys(), ...right.keys()])];
    for (const name of names) {
      const leftProperty = left.get(name);
      const rightProperty = right.get(name);
      if (leftProperty != null && rightProperty != null) {
        const valueEvidenceDiffers = leftProperty.node !== rightProperty.node
          || leftProperty.state !== rightProperty.state
          || !evaluationOpenSeamSetsEqual(leftProperty.openSeams, rightProperty.openSeams)
          || !sameEvaluationAlternativeValue(leftProperty.value, rightProperty.value);
        const presenceEvidenceDiffers = leftProperty.presence !== rightProperty.presence
          || !evaluationOpenSeamSetsEqual(leftProperty.presenceOpenSeams, rightProperty.presenceOpenSeams);
        result.set(name, new EvaluationObjectProperty(
          name,
          this.joinValue(leftProperty.value, rightProperty.value, `${path}.${name}`),
          sameReference(leftProperty.node, rightProperty.node),
          leftProperty.state === EvaluationObjectPropertyState.Closed
            && rightProperty.state === EvaluationObjectPropertyState.Closed
            ? EvaluationObjectPropertyState.Closed
            : EvaluationObjectPropertyState.Open,
          [
            ...leftProperty.openSeams,
            ...rightProperty.openSeams,
            ...(valueEvidenceDiffers ? [this.input.branchSeam] : []),
          ],
          leftProperty.presence === EvaluationObjectPropertyPresence.Present
            && rightProperty.presence === EvaluationObjectPropertyPresence.Present
            ? EvaluationObjectPropertyPresence.Present
            : EvaluationObjectPropertyPresence.Conditional,
          [
            ...leftProperty.presenceOpenSeams,
            ...rightProperty.presenceOpenSeams,
            ...(presenceEvidenceDiffers ? [this.input.branchSeam] : []),
          ],
        ));
        continue;
      }
      const property = leftProperty ?? rightProperty!;
      const value = this.projectSingleLaneValue(property.value, leftProperty == null ? 'right' : 'left', `${path}.${name}`);
      result.set(name, new EvaluationObjectProperty(
        name,
        value,
        property.node,
        property.state,
        property.openSeams,
        EvaluationObjectPropertyPresence.Conditional,
        [...property.presenceOpenSeams, this.input.branchSeam],
      ));
    }
    return result;
  }

  private joinedPropertyOrderOpenSeams(
    left: EvaluationObjectValue | EvaluationFunctionValue | EvaluationClassValue | EvaluationInstanceValue,
    right: EvaluationObjectValue | EvaluationFunctionValue | EvaluationClassValue | EvaluationInstanceValue,
  ): readonly EvaluationOpenSeam[] {
    const leftNames = evaluationEnumerableOwnPropertyNames(left.properties);
    const rightNames = evaluationEnumerableOwnPropertyNames(right.properties);
    return compactEvaluationOpenSeams([
      ...left.propertyOrderOpenSeams,
      ...right.propertyOrderOpenSeams,
      ...(sameStringSequence(leftNames, rightNames)
        && evaluationOpenSeamSetsEqual(left.propertyOrderOpenSeams, right.propertyOrderOpenSeams)
        ? []
        : [this.input.branchSeam]),
    ]);
  }

  private joinedPropertyShapeOpenSeams(
    left: EvaluationObjectValue | EvaluationFunctionValue | EvaluationClassValue | EvaluationInstanceValue,
    right: EvaluationObjectValue | EvaluationFunctionValue | EvaluationClassValue | EvaluationInstanceValue,
  ): readonly EvaluationOpenSeam[] {
    return compactEvaluationOpenSeams([
      ...left.shapeOpenSeams,
      ...right.shapeOpenSeams,
      ...(left.mayHaveUnknownProperties === right.mayHaveUnknownProperties
        && evaluationOpenSeamSetsEqual(left.shapeOpenSeams, right.shapeOpenSeams)
        ? []
        : [this.input.branchSeam]),
    ]);
  }

  private projectSingleLaneValue(
    value: EvaluationValue,
    lane: 'left' | 'right',
    path: string,
  ): EvaluationValue {
    if (!isMutableEvaluationValue(value)) {
      return value;
    }
    const laneIsLeft = lane === 'left';
    const laneGraph = laneIsLeft ? this.input.leftGraph : this.input.rightGraph;
    const otherGraph = laneIsLeft ? this.input.rightGraph : this.input.leftGraph;
    const source = laneGraph.sourceValue(value);
    if (source != null) {
      const other = otherGraph.forkValue(source);
      return laneIsLeft
        ? this.joinValue(value, other, path)
        : this.joinValue(other, value, path);
    }
    return this.joinValue(value, value, path);
  }

  private environmentShell(
    left: ModuleEnvironmentRecord,
    right: ModuleEnvironmentRecord,
  ): ModuleEnvironmentRecord {
    const cached = this.readEnvironmentPair(left, right);
    if (cached != null) {
      return cached;
    }
    const leftSource = this.input.leftGraph.sourceEnvironment(left);
    const rightSource = this.input.rightGraph.sourceEnvironment(right);
    const common = leftSource != null && leftSource === rightSource ? leftSource : null;
    const outer = left.outer == null && right.outer == null
      ? null
      : left.outer != null && right.outer != null
        ? this.environmentShell(left.outer, right.outer)
        : throwBranchJoinUnsupported('Sibling lexical environment chains did not align.');
    const target = common ?? new ModuleEnvironmentRecord(left.moduleKey, outer);
    if (target.outer !== outer || left.moduleKey !== right.moduleKey || target.moduleKey !== left.moduleKey) {
      throw new StaticEvaluationBranchJoinUnsupported('Sibling lexical environment identities did not align.');
    }
    this.writeEnvironmentPair(left, right, target);
    return target;
  }

  private populateEnvironment(
    left: ModuleEnvironmentRecord,
    right: ModuleEnvironmentRecord,
    target: ModuleEnvironmentRecord,
  ): void {
    if (this.populatedEnvironments.has(target)) {
      return;
    }
    this.populatedEnvironments.add(target);
    if (left.outer != null && right.outer != null && target.outer != null) {
      this.populateEnvironment(left.outer, right.outer, target.outer);
    }
    const names = [...new Set([
      ...left.readBindings().map((binding) => binding.name),
      ...right.readBindings().map((binding) => binding.name),
    ])];
    for (const name of names) {
      const leftBinding = left.readOwnBinding(name);
      const rightBinding = right.readOwnBinding(name);
      if (
        leftBinding == null
        || rightBinding == null
        || leftBinding.bindingKind !== rightBinding.bindingKind
        || leftBinding.mutable !== rightBinding.mutable
        || leftBinding.declaration !== rightBinding.declaration
      ) {
        throw new StaticEvaluationBranchJoinUnsupported(`Sibling binding '${name}' did not align.`);
      }
      const value = this.joinValue(leftBinding.value, rightBinding.value, `${this.input.path}.${name}`);
      const openSeams = compactEvaluationOpenSeams([
        ...leftBinding.openSeams,
        ...rightBinding.openSeams,
        ...(leftBinding.state === rightBinding.state
          && evaluationOpenSeamSetsEqual(leftBinding.openSeams, rightBinding.openSeams)
          ? []
          : [this.input.branchSeam]),
      ]);
      const state = leftBinding.state === EvaluationBindingState.Uninitialized
        && rightBinding.state === EvaluationBindingState.Uninitialized
        ? EvaluationBindingState.Uninitialized
        : value.kind === EvaluationValueKind.Unknown || openSeams.length > 0
          ? EvaluationBindingState.Open
          : EvaluationBindingState.Initialized;
      const targetBinding = target.readOwnBinding(name);
      if (targetBinding == null) {
        this.commitOperations.push(() => target.installBinding(new EvaluationBinding(
          name,
          leftBinding.bindingKind,
          leftBinding.mutable,
          leftBinding.declaration,
          state,
          value,
          openSeams,
        )));
      } else {
        this.commitOperations.push(() => targetBinding.replaceState(state, value, openSeams));
      }
    }
  }

  private representative(left: EvaluationValue, right: EvaluationValue, path: string): EvaluationValue {
    return representativeEvaluationValues(
      [left, right],
      path,
      this.input.sourceLabel,
      this.input.sourceBoundaryKind,
    ) ?? throwBranchJoinUnsupported(`Values at ${path} had no conservative representative.`);
  }

  private commonSourceValue(left: EvaluationValue, right: EvaluationValue): EvaluationValue | null {
    if (!isMutableEvaluationValue(left) || !isMutableEvaluationValue(right)) {
      return null;
    }
    const leftSource = this.input.leftGraph.sourceValue(left);
    const rightSource = this.input.rightGraph.sourceValue(right);
    return leftSource != null && leftSource === rightSource ? leftSource : null;
  }

  private createdValue<TValue extends EvaluationValue>(
    left: EvaluationValue,
    right: EvaluationValue,
    target: TValue,
  ): TValue {
    bindEvaluationValueJoin(left, right, target);
    this.newValues.add(target);
    return target;
  }

  private publish(created: boolean, populate: () => void, commit: () => void = populate): void {
    if (created) {
      populate();
    } else {
      this.commitOperations.push(commit);
    }
  }

  private readValuePair(left: EvaluationValue, right: EvaluationValue): EvaluationValue | null {
    return this.valuePairs.get(left)?.get(right) ?? null;
  }

  private writeValuePair(left: EvaluationValue, right: EvaluationValue, target: EvaluationValue): void {
    let rights = this.valuePairs.get(left);
    if (rights == null) {
      rights = new WeakMap();
      this.valuePairs.set(left, rights);
    }
    rights.set(right, target);
  }

  private readEnvironmentPair(
    left: ModuleEnvironmentRecord,
    right: ModuleEnvironmentRecord,
  ): ModuleEnvironmentRecord | null {
    return this.environmentPairs.get(left)?.get(right) ?? null;
  }

  private writeEnvironmentPair(
    left: ModuleEnvironmentRecord,
    right: ModuleEnvironmentRecord,
    target: ModuleEnvironmentRecord,
  ): void {
    let rights = this.environmentPairs.get(left);
    if (rights == null) {
      rights = new WeakMap();
      this.environmentPairs.set(left, rights);
    }
    rights.set(right, target);
  }

  private joinSet(left: EvaluationSetValue, right: EvaluationSetValue, path: string): EvaluationSetValue {
    const common = this.commonSourceValue(left, right);
    const target = common?.kind === EvaluationValueKind.Set
      ? common
      : this.createdValue(left, right, new EvaluationSetValue([], sameReference(left.node, right.node), undefined, left.weak));
    if (left.weak !== right.weak) {
      throw new StaticEvaluationBranchJoinUnsupported('Sibling Set capabilities did not align.');
    }
    this.writeValuePair(left, right, target);
    const joined = joinKeyedRows(
      left.elements, right.elements, row => row.value,
      (a, b, index) => new EvaluationSetElement(
        this.joinValue(a.value, b.value, `${path}.key.${index}`),
        sameReference(a.expression, b.expression),
        this.joinKeyedSeams(a.openSeams, b.openSeams, a.expression === b.expression),
        a.state === b.state ? a.state : EntryState.Conditional,
        this.joinKeyedSeams(a.presenceOpenSeams, b.presenceOpenSeams, a.state === b.state),
      ),
      (row, lane, index) => new EvaluationSetElement(
        this.projectSingleLaneValue(row.value, lane, `${path}.key.${index}`),
        row.expression, row.openSeams, EntryState.Conditional,
        [...row.presenceOpenSeams, this.input.branchSeam],
      ),
    );
    const shape = this.joinKeyedShape(left.shape, right.shape, joined);
    this.publish(common == null, () => target.replaceElements(joined.rows, shape));
    return target;
  }

  private joinMap(left: EvaluationMapValue, right: EvaluationMapValue, path: string): EvaluationMapValue {
    const common = this.commonSourceValue(left, right);
    const target = common?.kind === EvaluationValueKind.Map
      ? common
      : this.createdValue(left, right, new EvaluationMapValue([], sameReference(left.node, right.node), undefined, left.weak));
    if (left.weak !== right.weak) {
      throw new StaticEvaluationBranchJoinUnsupported('Sibling Map capabilities did not align.');
    }
    this.writeValuePair(left, right, target);
    const joined = joinKeyedRows(
      left.entries, right.entries, row => row.key,
      (a, b, index, mode) => {
        // Preserve graph visitation order. Aligned histories retain every
        // key/value pair. In a reconciled row only the live value survives.
        const keyPath = `${path}.key.${index}`;
        const valuePath = `${path}.value.${index}`;
        let key: EvaluationValue;
        let value: EvaluationValue;
        if (mode === 'aligned') {
          key = this.joinValue(a.key, b.key, keyPath);
          value = this.joinValue(a.value, b.value, valuePath);
        } else {
          value = a.state === EntryState.Deleted
            ? this.projectSingleLaneValue(b.value, 'right', valuePath)
            : b.state === EntryState.Deleted
              ? this.projectSingleLaneValue(a.value, 'left', valuePath)
              : this.joinValue(a.value, b.value, valuePath);
          key = this.joinValue(a.key, b.key, keyPath);
        }
        return new EvaluationMapEntry(
          key, value,
          sameReference(a.keyExpression, b.keyExpression),
          sameReference(a.valueExpression, b.valueExpression),
          this.joinKeyedSeams(a.keyOpenSeams, b.keyOpenSeams, a.keyExpression === b.keyExpression),
          this.joinKeyedSeams(a.valueOpenSeams, b.valueOpenSeams,
            a.valueExpression === b.valueExpression && sameEvaluationAlternativeValue(a.value, b.value)),
          a.state === b.state ? a.state : EntryState.Conditional,
          this.joinKeyedSeams(a.presenceOpenSeams, b.presenceOpenSeams, a.state === b.state),
        );
      },
      (row, lane, index) => new EvaluationMapEntry(
        this.projectSingleLaneValue(row.key, lane, `${path}.key.${index}`),
        this.projectSingleLaneValue(row.value, lane, `${path}.value.${index}`),
        row.keyExpression, row.valueExpression, row.keyOpenSeams, row.valueOpenSeams,
        EntryState.Conditional,
        [...row.presenceOpenSeams, this.input.branchSeam],
      ),
    );
    const shape = this.joinKeyedShape(left.shape, right.shape, joined);
    this.publish(common == null, () => target.replaceEntries(joined.rows, shape));
    return target;
  }

  private joinKeyedShape(
    left: EvaluationKeyedCollectionShape,
    right: EvaluationKeyedCollectionShape,
    agreement: KeyedAgreement,
  ): EvaluationKeyedCollectionShape {
    const sameSize = left.exactSize === right.exactSize;
    return EvaluationKeyedCollectionShape.from({
      exactSize: sameSize ? left.exactSize : null,
      hasExactMembership: agreement.present && left.hasExactMembership && right.hasExactMembership,
      hasExactOrder: agreement.ordered && left.hasExactOrder && right.hasExactOrder,
      sizeOpenSeams: this.joinKeyedSeams(left.sizeOpenSeams, right.sizeOpenSeams, sameSize),
      membershipOpenSeams: this.joinKeyedSeams(left.membershipOpenSeams, right.membershipOpenSeams,
        agreement.candidates && left.hasExactMembership === right.hasExactMembership),
      orderOpenSeams: this.joinKeyedSeams(left.orderOpenSeams, right.orderOpenSeams,
        agreement.ordered && left.hasExactOrder === right.hasExactOrder),
    });
  }

  private joinKeyedSeams(
    left: readonly EvaluationOpenSeam[],
    right: readonly EvaluationOpenSeam[],
    same: boolean,
  ): readonly EvaluationOpenSeam[] {
    return [...left, ...right, ...(same && evaluationOpenSeamSetsEqual(left, right) ? [] : [this.input.branchSeam])];
  }
}

function isMutableEvaluationValue(value: EvaluationValue): boolean {
  switch (value.kind) {
    case EvaluationValueKind.Unknown:
      return value.retainedCandidate != null && isMutableEvaluationValue(value.retainedCandidate);
    case EvaluationValueKind.Array:
    case EvaluationValueKind.Set:
    case EvaluationValueKind.Map:
    case EvaluationValueKind.Object:
    case EvaluationValueKind.BoundaryObject:
    case EvaluationValueKind.Function:
    case EvaluationValueKind.Class:
    case EvaluationValueKind.Instance:
    case EvaluationValueKind.ModuleNamespace:
    case EvaluationValueKind.Promise:
      return true;
    default:
      return false;
  }
}

function replaceProperties(
  target: Map<string, EvaluationObjectProperty>,
  source: ReadonlyMap<string, EvaluationObjectProperty>,
): void {
  target.clear();
  for (const [name, property] of source) {
    target.set(name, property);
  }
}

function sameReference<T>(left: T, right: T): T | null {
  return left === right ? left : null;
}

function sameStringSequence(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameEvaluationAlternativeValue(left: EvaluationValue, right: EvaluationValue): boolean {
  return left === right
    || evaluationSameValueDecision(left, right) === EvaluationValueRelationKind.Match;
}

function sameEvaluationKeyedAlternative(left: EvaluationValue, right: EvaluationValue): boolean {
  return left === right
    || evaluationSameValueZeroDecision(left, right) === EvaluationValueRelationKind.Match;
}

function sameArrayElementPositions(
  left: readonly EvaluationArrayElement[],
  right: readonly EvaluationArrayElement[],
  ordered: boolean,
): boolean {
  const leftPositions = left.map((element) => element.runtimeIndex);
  const rightPositions = right.map((element) => element.runtimeIndex);
  if (!ordered) {
    leftPositions.sort(compareNullableNumbers);
    rightPositions.sort(compareNullableNumbers);
  }
  return leftPositions.length === rightPositions.length
    && leftPositions.every((position, index) => position === rightPositions[index]);
}

function sameArrayUncertaintySets(
  left: readonly EvaluationArrayUncertainty[],
  right: readonly EvaluationArrayUncertainty[],
): boolean {
  return left.length === right.length
    && left.every((uncertainty) => right.some((candidate) =>
      uncertainty.kind === candidate.kind
      && uncertainty.node === candidate.node
      && uncertainty.boundaryKind === candidate.boundaryKind
      && uncertainty.boundaryPath === candidate.boundaryPath
    ));
}

function compareNullableNumbers(left: number | null, right: number | null): number {
  return left == null
    ? right == null ? 0 : 1
    : right == null ? -1 : left - right;
}

function throwBranchJoinUnsupported(message: string): never {
  throw new StaticEvaluationBranchJoinUnsupported(message);
}

function keyedHistoriesAlign<TRow extends { readonly state: EntryState }>(
  left: readonly TRow[],
  right: readonly TRow[],
  key: (row: TRow) => EvaluationValue,
): boolean {
  return left.length === right.length
    && left.every((row, index) =>
      row.state === right[index]!.state
      && sameEvaluationKeyedAlternative(key(row), key(right[index]!))
    );
}

interface KeyedAgreement {
  /** Definitely present keys determine whether already-exact membership stays exact. */
  readonly present: boolean;
  /** Both branches have the same non-deleted keys with the same presence states. */
  readonly candidates: boolean;
  /** Candidate states match in iteration order, ignoring deleted entries. */
  readonly ordered: boolean;
}

function joinKeyedRows<TRow extends { readonly state: EntryState }>(
  left: readonly TRow[],
  right: readonly TRow[],
  key: (row: TRow) => EvaluationValue,
  pair: (a: TRow, b: TRow, index: number, mode: 'aligned' | 'current') => TRow,
  single: (row: TRow, lane: 'left' | 'right', index: string) => TRow,
): KeyedAgreement & { readonly rows: TRow[] } {
  // Identical history also proves identical current keys and order. Retain
  // tombstones for live iterators without building a current-key index.
  if (keyedHistoriesAlign(left, right, key)) {
    const rows = left.map((row, i) => pair(row, right[i]!, i, 'aligned'));
    return { rows, present: true, candidates: true, ordered: true };
  }

  const identities = new EvaluationKeyedAlternativeKeys();
  function current(history: readonly TRow[]): Map<unknown, TRow> {
    const latest = new Map<unknown, TRow>();
    for (const row of history) {
      const id = identities.key(key(row));
      // Overwrite alone would keep the position of a deleted predecessor.
      latest.delete(id);
      latest.set(id, row);
    }
    return latest;
  }

  const leftRows = current(left);
  const rightRows = current(right);
  // All current rows (even deleted ones) have a stable path index. Only
  // non-deleted rows consume a position in the candidate order.
  const activeRight = [...rightRows.values()].filter(row => row.state !== EntryState.Deleted);
  const rows: TRow[] = [];
  let present = true;
  let candidates = true;
  let ordered = true;
  let position = 0;
  let leftIndex = 0;
  for (const [id, a] of leftRows) {
    const i = leftIndex++;
    const b = rightRows.get(id);
    const rightState = b?.state ?? EntryState.Deleted;
    if ((a.state === EntryState.Present) !== (rightState === EntryState.Present)) {
      present = false;
    }
    if (a.state !== rightState) candidates = false;
    if (a.state === EntryState.Deleted) {
      if (rightState === EntryState.Deleted) continue;
    } else if (activeRight[position++] !== b) {
      ordered = false;
    }
    rows.push(b == null ? single(a, 'left', String(i)) : pair(a, b, i, 'current'));
  }
  let rightIndex = 0;
  for (const [id, b] of rightRows) {
    const i = rightIndex++;
    if (leftRows.has(id) || b.state === EntryState.Deleted) continue;
    if (b.state === EntryState.Present) present = false;
    candidates = false;
    rows.push(single(b, 'right', `right.${i}`));
  }
  return { rows, present, candidates, ordered: candidates && ordered };
}
