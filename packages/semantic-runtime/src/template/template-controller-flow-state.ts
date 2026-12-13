import type { BindingScope } from '../configuration/scope.js';
import type { HydrateTemplateControllerInstruction } from './instruction-ir.js';
import type { RuntimeControllerFrame } from './runtime-controller.js';

/** One concrete template-controller application retained across sibling flow traversal. */
export class TemplateControllerFlowApplication {
  constructor(
    readonly instruction: HydrateTemplateControllerInstruction,
    readonly controller: RuntimeControllerFrame | null,
  ) {}
}

/** An else-if condition executes in the false scope of its predecessors, not the outer sibling scope. */
class ConditionalApplication extends TemplateControllerFlowApplication {
  constructor(
    instruction: HydrateTemplateControllerInstruction,
    controller: RuntimeControllerFrame | null,
    readonly conditionScope: BindingScope,
  ) {
    super(instruction, controller);
  }
}

export class TemplateControllerPromiseState {
  constructor(
    readonly application: TemplateControllerFlowApplication,
    readonly valueScope: BindingScope,
  ) {}
}

export const enum TemplateControllerPromiseSettlementKind {
  Fulfilled = 'fulfilled',
  Rejected = 'rejected',
}

export class TemplateControllerFlowState {
  private readonly previousIfByParentScope = new Map<string, ConditionalApplication>();
  private readonly promiseByChildScopeState = new Map<string, TemplateControllerPromiseState>();
  private readonly switchByChildScopeState = new Map<string, TemplateControllerFlowApplication[]>();

  rememberIf(
    parent: BindingScope,
    instruction: HydrateTemplateControllerInstruction,
    controller: RuntimeControllerFrame | null,
  ): void {
    this.previousIfByParentScope.set(
      parent.productHandle,
      new ConditionalApplication(instruction, controller, parent),
    );
  }

  consumeIf(parent: BindingScope): ConditionalApplication | null {
    const application = this.previousIfByParentScope.get(parent.productHandle) ?? null;
    this.previousIfByParentScope.delete(parent.productHandle);
    return application;
  }

  /** Expose only the linked immediate inner If at its outer Else's sibling frontier. */
  forwardLinkedIf(
    parent: BindingScope,
    child: BindingScope,
    owner: HydrateTemplateControllerInstruction,
  ): void {
    const nested = this.consumeIf(child);
    if (child !== parent && nested != null && nested.instruction.node.productHandle === owner.node.productHandle) {
      this.previousIfByParentScope.set(parent.productHandle, nested);
    }
  }

  clearBranch(parent: BindingScope): void {
    this.previousIfByParentScope.delete(parent.productHandle);
  }

  rememberPromise(
    childScope: BindingScope,
    instruction: HydrateTemplateControllerInstruction,
    controller: RuntimeControllerFrame | null,
    valueScope: BindingScope,
  ): void {
    this.promiseByChildScopeState.set(
      childScope.productHandle,
      new TemplateControllerPromiseState(
        new TemplateControllerFlowApplication(instruction, controller),
        valueScope,
      ),
    );
  }

  readPromise(childScope: BindingScope): TemplateControllerPromiseState | null {
    return readFlowStateThroughPredecessors(this.promiseByChildScopeState, childScope);
  }

  forgetPromise(childScope: BindingScope): void {
    this.promiseByChildScopeState.delete(childScope.productHandle);
  }

  rememberSwitch(
    childScope: BindingScope,
    instruction: HydrateTemplateControllerInstruction,
    controller: RuntimeControllerFrame | null,
  ): void {
    const nested = this.switchByChildScopeState.get(childScope.productHandle) ?? [];
    nested.push(new TemplateControllerFlowApplication(instruction, controller));
    this.switchByChildScopeState.set(childScope.productHandle, nested);
  }

  readSwitch(childScope: BindingScope): TemplateControllerFlowApplication | null {
    return readFlowStateThroughPredecessors(this.switchByChildScopeState, childScope)?.at(-1) ?? null;
  }

  forgetSwitch(childScope: BindingScope): void {
    const nested = this.switchByChildScopeState.get(childScope.productHandle);
    nested?.pop();
    if (nested?.length === 0) this.switchByChildScopeState.delete(childScope.productHandle);
  }
}

function readFlowStateThroughPredecessors<T>(
  states: ReadonlyMap<string, T>,
  scope: BindingScope,
): T | null {
  let current: BindingScope | null = scope;
  while (current != null) {
    const state = states.get(current.productHandle);
    if (state != null) {
      return state;
    }
    current = current.predecessor;
  }
  return null;
}
