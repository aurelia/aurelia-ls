import type { OpenSeamReasonKind } from '../kernel/open-seam.js';
import type {
  AddressHandle,
  HotDetailHandle,
  IdentityHandle,
} from '../kernel/handles.js';
import type { CheckerExpressionTypeEvaluator } from '../type-system/expression-type-evaluator.js';
import type {
  CheckerTypeMemberKind,
  CheckerTypeReference,
} from '../type-system/type-shape.js';
import type { RuntimeRenderingEmission } from '../template/runtime-rendering-materializer.js';
import type { RuntimeExpressionResourcePlan } from '../template/runtime-expression-resource-plan.js';
import type { RuntimeControllerBindEmission } from '../template/runtime-controller-bind-materializer.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { RuntimeInstructionScopeLookup } from './runtime-binding-expression.js';
import type { RuntimeBindingSourceExpressionContextProjector } from './runtime-binding-source-expression-context.js';
import type {
  RuntimeBindingValueChannel,
  RuntimeBindingValueChannelAuthority,
  RuntimeBindingValueChannelKind,
  RuntimeBindingValueChannelCouplingKind,
  RuntimeBindingPrimitiveValue,
} from './runtime-binding-observation.js';
import type { RuntimeOperationRealization } from '../runtime-expression/runtime-operation.js';

export type { RuntimeValueChannelBinding } from './runtime-binding-expression.js';

export type RuntimeBindingValueChannelDraft = {
  readonly soleOptionBinding?: RuntimeBindingValueChannel['soleOptionBinding'];
  readonly channelKind: RuntimeBindingValueChannelKind;
  readonly authority: RuntimeBindingValueChannelAuthority;
  readonly runtimeValueType: CheckerTypeReference | null;
  readonly valueDomain: readonly string[];
  readonly primitiveValueDomain?: readonly RuntimeBindingPrimitiveValue[];
  readonly isCollection: boolean | null;
  readonly usesCustomMatcher?: boolean;
  readonly observerCouplings?: readonly RuntimeBindingValueChannelCouplingKind[];
  readonly openReason: string | null;
  readonly openReasonKinds?: readonly OpenSeamReasonKind[];
};

export type RuntimeBindingValueChannelDraftResult = {
  readonly draft: RuntimeBindingValueChannelDraft;
  readonly realization: RuntimeOperationRealization;
  /** Upstream product owner whose cited seam caused this open draft, or null for channel-local pressure. */
  readonly openReasonOwnerIdentityHandle: IdentityHandle | null;
  /** Object type tested by a guarded source-member read. */
  readonly admittedSourceOwnerType: CheckerTypeReference | null;
  readonly admittedSourceValueType: CheckerTypeReference | null;
  readonly admittedSourceMemberKind: CheckerTypeMemberKind | `${CheckerTypeMemberKind}` | null;
  /** Exact projected member retained before the guarded-access result is compressed into a value channel. */
  readonly admittedSourceMemberHandle: HotDetailHandle | null;
  readonly admittedSourceMemberSourceAddressHandle: AddressHandle | null;
};

export interface BindingValueChannelDraftContext {
  readonly input: {
    readonly runtimeBindings: RuntimeRenderingEmission;
    readonly expressionResourcePlan: RuntimeExpressionResourcePlan;
    readonly controllerBind: RuntimeControllerBindEmission;
  };
  readonly instructionScopes: RuntimeInstructionScopeLookup;
  readonly sourceExpressionContexts: RuntimeBindingSourceExpressionContextProjector;
  readonly evaluator: CheckerExpressionTypeEvaluator;
  readonly typeSystem: TypeSystemProject | null;
}

export type BindingSourceTypeReader = () => CheckerTypeReference | null;

export type CheckedSourceShape = {
  readonly kind: 'boolean' | 'collection' | 'map' | 'dynamic' | 'other' | 'open';
  readonly elementType?: CheckerTypeReference | null;
  readonly mapValueType?: CheckerTypeReference | null;
  readonly sourceType?: CheckerTypeReference | null;
  readonly dynamicMode?: 'collection-or-boolean' | 'map-or-boolean';
};

export type SelectMultipleMode =
  | {
    readonly kind: 'single' | 'multiple';
  }
  | {
    readonly kind: 'dynamic';
  }
  | {
    readonly kind: 'open';
    readonly openReason: string;
    readonly openReasonKinds: readonly OpenSeamReasonKind[];
  };

export type BindingValueExpression = {
  readonly valueType: CheckerTypeReference | null;
  readonly valueDomain: readonly string[];
  readonly primitiveValueDomain: readonly RuntimeBindingPrimitiveValue[];
};
