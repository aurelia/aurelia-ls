import type ts from "typescript";

import {
  EvaluationUndefined,
  EvaluationValueKind,
  type EvaluationValue,
} from "./value.js";

/** Binding source category inside an evaluator environment. */
export const enum EvaluationBindingKind {
  /** Binding introduced by `var`. */
  Var = "var",
  /** Binding introduced by `let`. */
  Let = "let",
  /** Binding introduced by `const`. */
  Const = "const",
  /** Binding introduced by a function declaration. */
  Function = "function",
  /** Binding introduced by a class declaration. */
  Class = "class",
  /** Binding introduced by an import declaration. */
  Import = "import",
  /** Binding introduced for a supported function call parameter. */
  Parameter = "parameter",
}

/** Current lifecycle state of one evaluator binding. */
export const enum EvaluationBindingState {
  /** Binding exists but has not received a value yet. */
  Uninitialized = "uninitialized",
  /** Binding has a concrete evaluator-local value. */
  Initialized = "initialized",
  /** Binding exists but evaluation could not close its value. */
  Open = "open",
}

/** One lexical binding cell inside an evaluator environment. */
export class EvaluationBinding {
  constructor(
    /** Name used for lexical lookup. */
    readonly name: string,
    /** Source category that introduced this binding. */
    readonly bindingKind: EvaluationBindingKind,
    /** Whether assignment may update this binding. */
    readonly mutable: boolean,
    /** Source node that declared this binding, when known. */
    readonly declaration: ts.Node | null,
    /** Current binding state. */
    public state: EvaluationBindingState = EvaluationBindingState.Uninitialized,
    /** Current evaluator-local value. */
    public value: EvaluationValue = EvaluationUndefined,
  ) {}
}

/** ECMAScript-like environment record for one module or evaluator-local call frame. */
export class EvaluationEnvironment {
  readonly #bindings = new Map<string, EvaluationBinding>();
  readonly #root: EvaluationEnvironment;

  constructor(
    /** Module or call-frame key that owns this environment. */
    readonly moduleKey: string,
    private readonly parent: EvaluationEnvironment | null = null,
    private readonly functionScope = false,
    private readonly copiedFrom: EvaluationEnvironment | null = null,
  ) {
    this.#root = parent === null ? this : parent.#root;
  }

  /** A block owns its declarations and can assign visible bindings in its surrounding scope. */
  child(moduleKey = this.moduleKey): EvaluationEnvironment {
    return new EvaluationEnvironment(moduleKey, this);
  }

  /** Function-local var declarations stop here; outer cells remain writable. */
  callFrame(moduleKey = this.moduleKey): EvaluationEnvironment {
    return new EvaluationEnvironment(moduleKey, this, true);
  }

  /** Whether a closure directly captures this lexical chain. */
  hasLexicalScope(candidate: EvaluationEnvironment): boolean {
    return this === candidate || this.parent?.hasLexicalScope(candidate) === true;
  }

  /** A DI read takes a private snapshot of a module. Re-entering a helper
   * declared in that module must use this snapshot, not mutate the boot index. */
  capture(candidate: EvaluationEnvironment): EvaluationEnvironment | null {
    // A closure returned to a caller can still reach its detached locals.
    if (this.#root === candidate.#root) return candidate;
    const origin = candidate.copiedFrom ?? candidate;
    if (this.copiedFrom === origin) return this;
    for (let cursor = this.parent; cursor; cursor = cursor.parent) {
      if (cursor.copiedFrom === origin) return cursor;
    }
    return null;
  }

  /** Declare or replace a binding cell. */
  declareBinding(
    /** Name used for lexical lookup. */
    name: string,
    /** Source category that introduced this binding. */
    bindingKind: EvaluationBindingKind,
    /** Whether assignment may update this binding. */
    mutable: boolean,
    /** Source node that declared this binding, when known. */
    declaration: ts.Node | null,
  ): EvaluationBinding {
    const binding = new EvaluationBinding(name, bindingKind, mutable, declaration);
    this.#bindings.set(name, binding);
    return binding;
  }

  /** Initialize a binding, declaring it first if tolerant evaluation needs to. */
  initializeBinding(
    /** Name used for lexical lookup. */
    name: string,
    /** Value to store. */
    value: EvaluationValue,
    /** Source category that introduced this binding. */
    bindingKind: EvaluationBindingKind,
    /** Whether assignment may update this binding. */
    mutable: boolean,
    /** Source node that declared this binding, when known. */
    declaration: ts.Node | null,
  ): EvaluationBinding {
    if (bindingKind === EvaluationBindingKind.Var && this.parent !== null && !this.functionScope) {
      return this.parent.initializeBinding(name, value, bindingKind, mutable, declaration);
    }
    const binding = this.#bindings.get(name) ?? this.declareBinding(name, bindingKind, mutable, declaration);
    binding.value = value;
    binding.state = value.kind === EvaluationValueKind.Unknown
      ? EvaluationBindingState.Open
      : EvaluationBindingState.Initialized;
    return binding;
  }

  /** Assign an existing mutable binding. */
  setBinding(
    /** Name used for lexical lookup. */
    name: string,
    /** Value to store. */
    value: EvaluationValue,
  ): boolean {
    const binding = this.readBinding(name);
    if (binding === null || !binding.mutable) {
      return false;
    }
    binding.value = value;
    binding.state = value.kind === EvaluationValueKind.Unknown
      ? EvaluationBindingState.Open
      : EvaluationBindingState.Initialized;
    return true;
  }

  /** Read a binding cell by lexical name. */
  readBinding(
    /** Name used for lexical lookup. */
    name: string,
  ): EvaluationBinding | null {
    return this.#bindings.get(name) ?? this.parent?.readBinding(name) ?? null;
  }

  /** Read a binding value by lexical name. */
  readValue(
    /** Name used for lexical lookup. */
    name: string,
  ): EvaluationValue | null {
    return this.readBinding(name)?.value ?? null;
  }

  /** Read all binding cells in insertion order. */
  readBindings(): readonly EvaluationBinding[] {
    if (this.parent === null) return [...this.#bindings.values()];
    const visible = new Map(this.parent.readBindings().map(binding => [binding.name, binding]));
    for (const binding of this.#bindings.values()) visible.set(binding.name, binding);
    return [...visible.values()];
  }

  /** Clone this environment for branch or function-call interpretation. */
  clone(
    /** Module or call-frame key for the cloned environment. */
    moduleKey: string = this.moduleKey,
  ): EvaluationEnvironment {
    const clone = new EvaluationEnvironment(moduleKey, this.parent?.clone(moduleKey), this.functionScope, this.copiedFrom ?? this);
    for (const binding of this.#bindings.values()) {
      clone.#bindings.set(
        binding.name,
        new EvaluationBinding(
          binding.name,
          binding.bindingKind,
          binding.mutable,
          binding.declaration,
          binding.state,
          binding.value,
        ),
      );
    }
    return clone;
  }
}
