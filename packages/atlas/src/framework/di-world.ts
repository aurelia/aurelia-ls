import ts from "typescript";

import { uniqueFirstByKey } from "../collections.js";
import {
  EvaluationBindingKind,
  EvaluationClassValue,
  EvaluationEnvironment,
  EvaluationFunctionValue,
  EvaluationUnknownValue,
  EvaluationValueKind,
  readEvaluationTruthiness,
  StaticEvaluator,
  type EvaluationValue,
} from "../evaluation/index.js";
import type { SourceRange } from "../inquiry/locus.js";
import {
  readAureliaFrameworkPackageNames,
  readTypeScriptCallSiteEntry,
  readTypeScriptExpressionFact,
  isAssignmentOperator,
  propertyOrIdentifierName,
  propertyNameText,
  requiredSourceFileIdentity,
  sourceRangeForSourceFileNode,
  SourceProjectKeyedMemo,
  unwrapExpression,
  type TypeScriptCallSiteEntry,
  type TypeScriptExpressionFact,
  type SourceProject,
} from "../source/index.js";
import {
  FrameworkDiResolverStrategy,
  FrameworkRelationshipClosure,
  FrameworkRelationshipEndpointKind,
  FrameworkRelationshipRelation,
  type FrameworkRelationshipAtom,
  type FrameworkRelationshipEndpoint,
} from "./relationships.js";
import { readFrameworkModuleBootIndex } from "./module-boot.js";
import { frameworkDiKeyAtSource, frameworkRegistrationFactoryStrategy, readFrameworkDiIndex, type FrameworkDiKeyRow } from "./di-index.js";
import { sourceNodeForDiRange } from "./di-source.js";
import {
  FrameworkResourceRuntimePolicy,
  type FrameworkResourceInstanceLifetime,
} from "./resources.js";

const configurationDiWorldMemo = new SourceProjectKeyedMemo<string, FrameworkDiWorld>();

/** Runtime-shaped value lane admitted by abstract container registration. */
export type FrameworkDiAdmissionKind =
  | "configuration"
  | "interface-default"
  | "registry"
  | "registration-helper"
  | "class"
  | "resource"
  | "unknown";

/** Container dependency access observed while scanning a registered provider. */
export type FrameworkDiDependencyAccess =
  | "get"
  | "get-all"
  | "get-resolver"
  | "has"
  | "find"
  | "invoke"
  | "resolve";

/** Role a resolver slot plays after configuration spending. */
export type FrameworkDiResolverSlotRole =
  | "di-key-provider"
  | "resource-type-factory";

/** Source-level value identity used by DI world rows. */
export class FrameworkDiValueRef {
  constructor(
    /** Stable value lane. */
    readonly kind: "interface" | "class" | "class-expression" | "resource" | "registry" | "function" | "function-expression" | "object" | "value" | "unknown",
    /** Human-readable identity for rows and graph nodes. */
    readonly name: string,
    /** Exact source range for the identity when visible. */
    readonly source?: SourceRange,
  ) {}
}

/** One value admitted while spending a configuration or registry register call. */
export class FrameworkDiRegistrationAdmission {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Owning configuration or registry path. */
    readonly owner: string,
    /** Admission lane. */
    readonly kind: FrameworkDiAdmissionKind,
    /** Value admitted by this row. */
    readonly value: FrameworkDiValueRef,
    /** Register argument path, including spread/catalog expansion. */
    readonly path: readonly string[],
    /** Exact source evidence for the admitted expression. */
    readonly source: SourceRange | undefined,
    /** Human-facing summary. */
    readonly summary: string,
  ) {}
}

/** Resolver slot produced by spending a DI registration admission. */
export class FrameworkDiResolverSlot {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Key registered in the abstract container. */
    readonly key: FrameworkDiValueRef,
    /** Provider, alias target, callback, or instance value. */
    readonly provider: FrameworkDiValueRef,
    /** Runtime resolver strategy modeled for this slot. */
    readonly strategy: FrameworkDiResolverStrategy,
    /** Ontological role of the resolver row. */
    readonly role: FrameworkDiResolverSlotRole,
    /** Source admission that produced this slot. */
    readonly admissionId: string,
    /** Whether this row is exact, modeled, partial, or open. */
    readonly closure: FrameworkRelationshipClosure,
    /** Exact source evidence for the slot. */
    readonly source: SourceRange | undefined,
    /** Human-facing summary. */
    readonly summary: string,
  ) {}
}

/** Resource slot produced by framework resource registration fallback. */
export class FrameworkDiResourceSlot {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Registered resource key or class identity. */
    readonly key: FrameworkDiValueRef,
    /** Resource class admitted to the container. */
    readonly resource: FrameworkDiValueRef,
    /** Aurelia resource definition kind. */
    readonly resourceKind: string,
    /** Aurelia resource lookup name. */
    readonly resourceName: string,
    /** Runtime instance policy for this resource class. */
    readonly instanceLifetime: FrameworkResourceInstanceLifetime,
    /** Source admission that produced this slot. */
    readonly admissionId: string,
    /** Exact source evidence for the slot. */
    readonly source: SourceRange | undefined,
    /** Human-facing summary. */
    readonly summary: string,
  ) {}
}

/** Dependency edge discovered from provider source after DI registration spending. */
export class FrameworkDiDependencyRow {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Owning resolver slot. */
    readonly slotId: string,
    /** DI key whose provider owns this dependency. */
    readonly ownerKey: FrameworkDiValueRef,
    /** Provider whose source was scanned. */
    readonly ownerProvider: FrameworkDiValueRef,
    /** Dependency key requested by the provider. */
    readonly dependencyKey: FrameworkDiValueRef,
    /** Container/read mechanism. */
    readonly access: FrameworkDiDependencyAccess,
    /** Path through provider method, constructor, or class field. */
    readonly path: readonly string[],
    /** Exact dependency source. */
    readonly source: SourceRange | undefined,
    /** Exact call-site fact when this dependency came from a call expression. */
    readonly callSite: TypeScriptCallSiteEntry | undefined,
    /** Dependency key argument expression fact. */
    readonly argument: TypeScriptExpressionFact | undefined,
    /** Exact dependency key argument source. */
    readonly argumentSource: SourceRange | undefined,
    /** Human-facing summary. */
    readonly summary: string,
  ) {}
}

/** Runtime expression that carries a DI key or constructable type. */
export class FrameworkDiVariableKeyRef {
  constructor(
    /** Exact expression text used as the container key/type argument. */
    readonly expressionText: string,
    /** Checker symbol visible at the expression, when one exists. */
    readonly symbolName: string | null,
    /** Checker display type for the expression. */
    readonly checkerType: string | undefined,
    /** Checker apparent type for the expression. */
    readonly apparentType: string | undefined,
    /** Exact source range for the carrier expression. */
    readonly source: SourceRange | undefined,
  ) {}
}

/** Container dependency read whose key/type is carried by runtime value flow. */
export class FrameworkDiVariableDependencyRead {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Owning resolver slot. */
    readonly slotId: string,
    /** DI key whose provider owns this read. */
    readonly ownerKey: FrameworkDiValueRef,
    /** Provider whose source was scanned. */
    readonly ownerProvider: FrameworkDiValueRef,
    /** Container/read mechanism. */
    readonly access: FrameworkDiDependencyAccess,
    /** Runtime key/type carrier expression. */
    readonly variableKey: FrameworkDiVariableKeyRef,
    /** Why this read cannot be promoted to a stable dependency edge. */
    readonly reason: string,
    /** Path through provider method, constructor, or class field. */
    readonly path: readonly string[],
    /** Exact dependency source. */
    readonly source: SourceRange | undefined,
    /** Exact call-site fact when this dependency came from a call expression. */
    readonly callSite: TypeScriptCallSiteEntry | undefined,
    /** Dependency key/type argument expression fact. */
    readonly argument: TypeScriptExpressionFact | undefined,
    /** Exact dependency key/type argument source. */
    readonly argumentSource: SourceRange | undefined,
    /** Human-facing summary. */
    readonly summary: string,
  ) {}
}

/** Explicit open edge left while spending DI registrations. */
export class FrameworkDiWorldOpen {
  constructor(
    /** Stable row id. */
    readonly id: string,
    /** Owning configuration/registry/provider path. */
    readonly owner: string,
    /** Short open reason. */
    readonly reason: string,
    /** Source evidence for the open boundary. */
    readonly source: SourceRange | undefined,
  ) {}
}

/** Container identities visible while scanning provider source. */
class FrameworkDiContainerScanScope {
  readonly names = new Set<string>();
  readonly properties = new Set<string>();

  constructor(
    names: Iterable<string> = [],
    properties: Iterable<string> = [],
  ) {
    for (const name of names) {
      this.names.add(name);
    }
    for (const property of properties) {
      this.properties.add(property);
    }
  }

  clone(): FrameworkDiContainerScanScope {
    return new FrameworkDiContainerScanScope(this.names, this.properties);
  }
}

/** Abstract framework DI world derived from booted source values. */
export class FrameworkDiWorld {
  constructor(
    /** Configuration export that seeded this world. */
    readonly configurationExport: string,
    /** Values admitted by configuration and nested registries. */
    readonly admissions: readonly FrameworkDiRegistrationAdmission[],
    /** Resolver slots produced by registration spending. */
    readonly resolverSlots: readonly FrameworkDiResolverSlot[],
    /** Resource slots produced by resource registration fallback. */
    readonly resourceSlots: readonly FrameworkDiResourceSlot[],
    /** Provider dependency edges found after registration spending. */
    readonly dependencies: readonly FrameworkDiDependencyRow[],
    /** Runtime-produced dependency reads that did not close to stable DI keys. */
    readonly variableDependencies: readonly FrameworkDiVariableDependencyRead[],
    /** Open boundaries encountered during spending. */
    readonly opens: readonly FrameworkDiWorldOpen[],
  ) {}

}

/** Build/read one configuration or bundle's abstract DI world from linked framework source values. */
export function readFrameworkConfigurationDiWorld(
  sourceProject: SourceProject,
  packageId: string = "runtime-html",
  exportName: string = "StandardConfiguration",
): FrameworkDiWorld {
  const key = `${packageId}:${exportName}`;
  return configurationDiWorldMemo.read(sourceProject, key, () =>
    new FrameworkDiWorldBuilder(sourceProject).buildConfiguration(
      packageId,
      exportName,
    ),
  );
}

class FrameworkDiWorldBuilder {
  readonly #evaluator: StaticEvaluator;
  readonly #admissions: FrameworkDiRegistrationAdmission[] = [];
  readonly #resolverSlots: FrameworkDiResolverSlot[] = [];
  readonly #resourceSlots: FrameworkDiResourceSlot[] = [];
  readonly #dependencies: FrameworkDiDependencyRow[] = [];
  readonly #variableDependencies: FrameworkDiVariableDependencyRead[] = [];
  readonly #opens: FrameworkDiWorldOpen[] = [];
  readonly #activeRegisterFunctions = new Set<ts.FunctionLikeDeclaration>();
  readonly #checkedDefaultInterfaceKeys = new Set<string>();
  readonly #dependencyScanKeys = new Set<string>();
  #admissionSequence = 0;
  #slotSequence = 0;
  #dependencySequence = 0;
  #openSequence = 0;

  constructor(readonly sourceProject: SourceProject) {
    this.#evaluator = new StaticEvaluator(sourceProject);
  }

  buildConfiguration(packageId: string, exportName: string): FrameworkDiWorld {
    const read = readFrameworkModuleBootIndex(this.sourceProject).readExportValue(
      packageId,
      exportName,
    );
    const owner = `${packageId}:${exportName}`;
    if (read.value?.kind === EvaluationValueKind.Array) {
      this.spendRegistrationBundleArray(read.value, owner, ["bundle"]);
      this.closeDefaultInterfaceDependencyGraph();
      return this.world(owner);
    }
    if (read.value?.kind !== EvaluationValueKind.Object) {
      this.open(owner, `Configuration or bundle ${owner} did not evaluate to an object or array.`, undefined);
      return this.world(owner);
    }
    const register = read.value.properties.get("register")?.value;
    if (register?.kind !== EvaluationValueKind.Function) {
      this.open(owner, `Configuration ${owner} does not expose a static register function.`, sourceRangeForValue(this.sourceProject, read.value));
      return this.world(owner);
    }
    this.spendRegisterFunction(register, owner, ["register"]);
    this.closeDefaultInterfaceDependencyGraph();
    return this.world(owner);
  }

  private spendRegistrationBundleArray(
    value: Extract<EvaluationValue, { readonly kind: EvaluationValueKind.Array }>,
    owner: string,
    path: readonly string[],
  ): void {
    const frame = new EvaluationEnvironment(`${owner}:di-bundle`);
    value.elements.forEach((element, index) => {
      const sourceNode = element.expression ?? sourceNodeForValue(element.value);
      if (sourceNode === null) {
        this.open(owner, "Registration bundle element has no source node to spend.", sourceRangeForValue(this.sourceProject, element.value));
        return;
      }
      this.spendRegisterValue(
        element.value,
        sourceNode,
        frame,
        owner,
        [...path, String(index)],
      );
    });
    if (value.mayHaveUnknownElements) {
      this.open(owner, "Registration bundle array contains open spread or hole elements.", sourceRangeForValue(this.sourceProject, value));
    }
  }

  private world(owner: string): FrameworkDiWorld {
    return new FrameworkDiWorld(
      owner,
      [...this.#admissions],
      [...this.#resolverSlots],
      [...this.#resourceSlots],
      uniqueFirstByKey(this.#dependencies, (row) => `${row.slotId}:${row.dependencyKey.name}:${row.access}:${row.source?.filePath}:${row.source?.start.line}:${row.source?.start.character}`),
      uniqueFirstByKey(this.#variableDependencies, (row) => `${row.slotId}:${row.variableKey.expressionText}:${row.access}:${row.source?.filePath}:${row.source?.start.line}:${row.source?.start.character}`),
      [...this.#opens],
    );
  }

  private spendRegisterFunction(
    register: EvaluationFunctionValue,
    owner: string,
    path: readonly string[],
    thisValue: EvaluationValue | null = null,
    caller?: { readonly container: EvaluationValue; readonly args: readonly EvaluationValue[]; readonly frame: EvaluationEnvironment },
  ): void {
    const body = register.declaration.body;
    if (body === undefined) {
      this.open(owner, "Register function has no body.", sourceRangeForValue(this.sourceProject, register));
      return;
    }
    if (this.#activeRegisterFunctions.has(register.declaration)) {
      this.open(owner, "Register function is already active on this invocation path.", sourceRangeForValue(this.sourceProject, register));
      return;
    }
    const environment = caller?.frame.capture(register.environment)
      ?? register.environment.clone(`${owner}:di-register`);
    const frame = environment.callFrame();
    const container = caller?.container ?? new EvaluationUnknownValue("Abstract registration container.", register.declaration, true);
    frame.initializeBinding("$container", container, EvaluationBindingKind.Parameter, false, register.declaration);
    register.declaration.parameters.forEach((parameter, index) => {
      if (!ts.isIdentifier(parameter.name)) {
        return;
      }
      frame.initializeBinding(
        parameter.name.text,
        caller?.args[index] ?? (caller === undefined && index === 0
          ? container : new EvaluationUnknownValue("Register argument was not evaluated.", parameter)),
        EvaluationBindingKind.Parameter,
        true,
        parameter,
      );
    });
    if (thisValue !== null) {
      frame.initializeBinding(
        "this",
        thisValue,
        EvaluationBindingKind.Parameter,
        false,
        sourceNodeForValue(thisValue),
      );
    }

    this.#activeRegisterFunctions.add(register.declaration);
    try {
      if (ts.isBlock(body)) this.spendRegisterStatement(body, frame, owner, path);
      else this.spendRegisterExpression(body, frame, owner, path);
    } finally {
      this.#activeRegisterFunctions.delete(register.declaration);
    }
  }

  private evaluateLocalStatement(
    statement: ts.Statement,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): void {
    if (!ts.isVariableStatement(statement)) {
      return;
    }
    const bindingKind =
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
        ? EvaluationBindingKind.Const
        : (statement.declarationList.flags & ts.NodeFlags.Let) !== 0
          ? EvaluationBindingKind.Let
          : EvaluationBindingKind.Var;
    const mutable = bindingKind !== EvaluationBindingKind.Const;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer && unwrapExpression(declaration.initializer);
      const spend = init && (ts.isCallExpression(init) || containsRegisterCall(init));
      if (!ts.isIdentifier(declaration.name)) {
        if (spend) this.spendRegisterExpression(init, frame, owner, path);
        continue;
      }
      let resultFrame = frame;
      if (init && ts.isCallExpression(init)) {
        // Registration spending visits a captured helper's body. Don't
        // publish its writes once for the result and again for the effects.
        const target = unwrapExpression(init.expression);
        const callee = ts.isIdentifier(target)
          ? frame.readValue(target.text)
          : this.#evaluator.evaluateExpressionInEnvironment(target, frame.clone(), owner).value;
        if (callee?.kind === EvaluationValueKind.Function && callee.declaration.body) resultFrame = frame.clone();
      }
      const value = init === undefined
        ? new EvaluationUnknownValue("Local declaration has no initializer.", declaration)
        : this.#evaluator.evaluateExpressionInEnvironment(init, resultFrame, owner).value;
      if (spend) this.spendRegisterExpression(init, frame, owner, path);
      frame.initializeBinding(
        declaration.name.text,
        value,
        bindingKind,
        mutable,
        declaration,
      );
    }
  }

  private spendRegisterStatement(
    statement: ts.Statement,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): boolean {
    if (ts.isBlock(statement)) {
      const block = frame.child();
      for (const child of statement.statements) {
        if (ts.isFunctionDeclaration(child) && child.name) {
          block.initializeBinding(child.name.text, new EvaluationFunctionValue(child, block, child), EvaluationBindingKind.Function, false, child);
        }
      }
      return statement.statements.every(child => this.spendRegisterStatement(child, block, owner, path));
    }
    if (ts.isIfStatement(statement)) {
      const condition = this.#evaluator.evaluateExpressionInEnvironment(statement.expression, frame, owner).value;
      const truthy = readEvaluationTruthiness(condition);
      if (truthy === null) {
        this.open(owner, "Registration depends on a condition whose value is open.", sourceRangeForOptionalNode(this.sourceProject, statement.expression));
        this.#evaluator.invalidatePossibleWrites(statement, frame);
        return !mayChangeRegistrationContinuation(statement);
      }
      const branch = truthy ? statement.thenStatement : statement.elseStatement;
      return branch === undefined || this.spendRegisterStatement(branch, frame, owner, path);
    }
    if (ts.isReturnStatement(statement)) {
      if (statement.expression) this.spendRegisterExpression(statement.expression, frame, owner, path);
      return false;
    }
    if (ts.isThrowStatement(statement)) {
      this.open(owner, "Registration stopped at a throw.", sourceRangeForOptionalNode(this.sourceProject, statement));
      return false;
    }
    if (ts.isVariableStatement(statement)) {
      this.evaluateLocalStatement(statement, frame, owner, path);
      return true;
    }
    if (ts.isExpressionStatement(statement)) {
      this.spendRegisterExpression(statement.expression, frame, owner, path);
      return true;
    }
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEmptyStatement(statement)) return true;
    this.open(owner, `Registration statement ${ts.SyntaxKind[statement.kind]} is not interpreted.`, sourceRangeForOptionalNode(this.sourceProject, statement));
    this.#evaluator.invalidatePossibleWrites(statement, frame);
    return !mayChangeRegistrationContinuation(statement);
  }

  private spendRegisterExpression(
    expression: ts.Expression,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): void {
    const current = unwrapExpression(expression);
    if (!ts.isCallExpression(current)) {
      if (containsRegisterCall(current)) {
        this.open(owner, "Nested registration depends on an unsupported expression.", sourceRangeForOptionalNode(this.sourceProject, current));
        this.#evaluator.invalidatePossibleWrites(current, frame);
      } else {
        this.#evaluator.evaluateExpressionInEnvironment(current, frame, owner);
      }
      return;
    }
    if (isRegistrationProductRegisterCall(this.sourceProject, current)) {
      const target = current.arguments[0];
      if (target === undefined || !ts.isIdentifier(target) || frame.readValue(target.text) !== frame.readValue("$container")) {
        this.open(owner, "Registration targets a different or unresolved container.", sourceRangeForOptionalNode(this.sourceProject, current));
        return;
      }
      this.spendRegistrationHelperCall(
        current.expression.expression,
        frame,
        owner,
        [...path, "direct-register"],
      );
      return;
    }
    if (!isContainerRegisterCall(current)) {
      const container = frame.readValue("$container");
      const callee = this.#evaluator.evaluateExpressionInEnvironment(current.expression, frame, owner).value;
      const capturesFrame = callee.kind === EvaluationValueKind.Function && callee.declaration.body !== undefined &&
        frame.capture(callee.environment) !== null;
      const passesContainer = current.arguments.some(arg => ts.isIdentifier(arg) && frame.readValue(arg.text) === container);
      if (container !== null && (capturesFrame || passesContainer)) {
        if (callee.kind === EvaluationValueKind.Function && current.arguments.every(arg => !ts.isSpreadElement(arg))) {
          const args = current.arguments.map(arg => this.#evaluator.evaluateExpressionInEnvironment(arg, frame, owner).value);
          this.spendRegisterFunction(callee, owner, [...path, "helper"], null, { container, args, frame });
        } else {
          this.open(owner, "Container is passed to a helper whose registration effects are open.", sourceRangeForOptionalNode(this.sourceProject, current));
        }
      } else if (containsRegisterCall(current)) {
        this.open(owner, "A nested registry call has no modeled spending path.", sourceRangeForOptionalNode(this.sourceProject, current));
      } else {
        const args = current.arguments.filter(ts.isIdentifier).map(arg => frame.readValue(arg.text));
        const mutable = args.filter(arg => arg?.kind === EvaluationValueKind.Object || arg?.kind === EvaluationValueKind.Array);
        if (mutable.length > 0) {
          const body = callee.kind === EvaluationValueKind.Function ? callee.declaration.body : undefined;
          if (!body || !ts.isBlock(body) || body.statements.length > 0) {
            const reason = "A helper may mutate registration options passed to it.";
            this.open(owner, reason, sourceRangeForOptionalNode(this.sourceProject, current));
            for (const value of mutable) this.#evaluator.invalidateObjectAliases(frame, value, new EvaluationUnknownValue(reason, current));
          }
        }
      }
      return;
    }
    const receiver = current.expression;
    if (!ts.isPropertyAccessExpression(receiver) || !ts.isIdentifier(receiver.expression) ||
        frame.readValue(receiver.expression.text) !== frame.readValue("$container") || frame.readValue("$container") === null) {
      this.open(owner, "Register receiver is not the current configuration container.", sourceRangeForOptionalNode(this.sourceProject, current));
      return;
    }
    current.arguments.forEach((argument, index) =>
      this.spendRegisterArgument(argument, frame, owner, [...path, String(index)]),
    );
  }

  private spendRegisterArgument(
    argument: ts.Expression,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): void {
    if (ts.isSpreadElement(argument)) {
      const spread = this.#evaluator.evaluateExpressionInEnvironment(
        argument.expression,
        frame,
        owner,
      ).value;
      if (spread.kind !== EvaluationValueKind.Array) {
        this.open(owner, "Register spread did not evaluate to an array.", sourceRangeForOptionalNode(this.sourceProject, argument));
        return;
      }
      spread.elements.forEach((element, index) =>
      this.spendRegisterValue(
          element.value,
          element.expression ?? argument.expression,
          frame,
          owner,
          [...path, `spread:${index}`],
        ),
      );
      if (spread.mayHaveUnknownElements) {
        this.open(owner, "Register spread contains open elements.", sourceRangeForOptionalNode(this.sourceProject, argument));
      }
      return;
    }
    const value = this.#evaluator.evaluateExpressionInEnvironment(argument, frame, owner).value;
    this.spendRegisterValue(value, argument, frame, owner, path);
  }

  private spendRegisterValue(
    value: EvaluationValue,
    expression: ts.Node,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): void {
    const helper = ts.isExpression(expression) && ts.isCallExpression(unwrapExpression(expression))
      ? this.spendRegistrationHelperCall(unwrapExpression(expression), frame, owner, path)
      : false;
    if (helper) {
      return;
    }

    const interfaceKey = frameworkDiKeyAtSource(this.sourceProject, sourceRangeForOptionalNode(this.sourceProject, expression));
    if (interfaceKey !== null) {
      this.spendInterfaceDefault(interfaceKey, owner, path, true);
      return;
    }

    if (value.kind === EvaluationValueKind.Object) {
      const register = value.properties.get("register")?.value;
      const ref = valueRefForValue(this.sourceProject, value, expression);
      if (register?.kind === EvaluationValueKind.Function) {
        const admission = this.admit(owner, "registry", ref, path, expression);
        this.spendRegisterFunction(register, admission.value.name, [...path, "registry"], value);
        return;
      }
      if (isInterfaceSymbolValue(value)) {
        const admission = this.admit(owner, "registry", ref, path, expression);
        this.open(admission.id, `Interface ${ref.name} has no configured default registration to spend.`, admission.source);
        return;
      }
    }

    if (value.kind === EvaluationValueKind.Class) {
      this.spendClassValue(value, expression, owner, path);
      return;
    }

    if (value.kind === EvaluationValueKind.Unknown) {
      this.open(owner, value.reason, sourceRangeForOptionalNode(this.sourceProject, expression));
      this.admit(owner, "unknown", valueRefForValue(this.sourceProject, value, expression), path, expression);
      return;
    }

    this.admit(owner, "unknown", valueRefForValue(this.sourceProject, value, expression), path, expression);
  }

  private spendRegistrationHelperCall(
    expression: ts.Expression,
    frame: EvaluationEnvironment,
    owner: string,
    path: readonly string[],
  ): boolean {
    const call = unwrapExpression(expression);
    if (!ts.isCallExpression(call)) {
      return false;
    }
    const helper = frameworkRegistrationFactoryStrategy(this.sourceProject, call);
    if (helper === null) {
      return false;
    }
    if (helper === FrameworkDiResolverStrategy.Defer) {
      this.open(owner, "Deferred registration requires a registry lookup.", sourceRangeForOptionalNode(this.sourceProject, call));
      return true;
    }
    const keyArgument =
      helper === FrameworkDiResolverStrategy.Alias ? call.arguments[1] : call.arguments[0];
    const providerArgument =
      helper === FrameworkDiResolverStrategy.Alias ? call.arguments[0] : call.arguments[1];
    if (
      keyArgument === undefined ||
      providerArgument === undefined ||
      ts.isSpreadElement(keyArgument) ||
      ts.isSpreadElement(providerArgument)
    ) {
      this.open(owner, `Registration helper ${helper} does not expose key/provider arguments.`, sourceRangeForOptionalNode(this.sourceProject, call));
      return true;
    }
    const keyValue = this.#evaluator.evaluateExpressionInEnvironment(keyArgument, frame, owner).value;
    const providerValue = this.#evaluator.evaluateExpressionInEnvironment(providerArgument, frame, owner).value;
    const key = valueRefForValue(this.sourceProject, keyValue, keyArgument);
    const provider = valueRefForValue(this.sourceProject, providerValue, providerArgument);
    const admission = this.admit(owner, "registration-helper", provider, path, call);
    const unresolved = key.kind === "unknown" || provider.kind === "unknown";
    if (unresolved) this.open(owner, "Registration key or provider identity remains open.", sourceRangeForOptionalNode(this.sourceProject, call));
    this.addResolverSlot(
      admission.id,
      key,
      provider,
      helper,
      "di-key-provider",
      unresolved ? FrameworkRelationshipClosure.Partial : FrameworkRelationshipClosure.Exact,
      sourceRangeForOptionalNode(this.sourceProject, call),
    );
    return true;
  }

  private spendClassValue(
    value: EvaluationClassValue,
    expression: ts.Node,
    owner: string,
    path: readonly string[],
  ): void {
    const classRef = valueRefForValue(this.sourceProject, value, expression);
    const admission = this.admit(owner, "class", classRef, path, expression);
    const implementationKey = implementationRegisterKey(this.sourceProject, value);
    if (implementationKey !== null) {
      this.addResolverSlot(
        admission.id,
        implementationKey,
        classRef,
        FrameworkDiResolverStrategy.Singleton,
        "di-key-provider",
        FrameworkRelationshipClosure.Modeled,
        implementationKey.source ?? classRef.source,
      );
      this.addResolverSlot(
        admission.id,
        classRef,
        classRef,
        FrameworkDiResolverStrategy.Singleton,
        "di-key-provider",
        FrameworkRelationshipClosure.Modeled,
        classRef.source,
      );
      return;
    }

    const staticRegister = staticRegisterFunction(value);
    if (staticRegister !== null) {
      this.spendRegisterFunction(
        staticRegister,
        `${classRef.name}.register`,
        [...path, "static-register"],
        value,
      );
      return;
    }

    const metadataKeys = dynamicRegistrableMetadataKeysForClass(
      this.sourceProject,
      value,
    );
    if (metadataKeys.length > 0) {
      for (const key of metadataKeys) {
        this.addResolverSlot(
          admission.id,
          key,
          classRef,
          FrameworkDiResolverStrategy.Singleton,
          "di-key-provider",
          FrameworkRelationshipClosure.Modeled,
          classRef.source ?? key.source,
        );
      }
      return;
    }

    const metadataRegister = staticRegistrableMetadataRegisterFunction(
      this.sourceProject,
      value,
    );
    if (metadataRegister !== null) {
      this.spendRegisterFunction(
        metadataRegister,
        `${classRef.name}.metadata`,
        [...path, "metadata"],
        value,
      );
      return;
    }

    const resource =
      staticAuResourceRef(this.sourceProject, value) ??
      staticDefineResourceRef(this.sourceProject, value);
    if (resource !== null) {
      this.addResourceSlot(admission.id, resource, classRef, resource.source ?? classRef.source);
      this.addResolverSlot(
        admission.id,
        classRef,
        classRef,
        FrameworkDiResolverStrategy.Singleton,
        "resource-type-factory",
        FrameworkRelationshipClosure.Modeled,
        classRef.source,
      );
      return;
    }

    this.addResolverSlot(
      admission.id,
      classRef,
      classRef,
      FrameworkDiResolverStrategy.Singleton,
      "di-key-provider",
      FrameworkRelationshipClosure.Modeled,
      classRef.source,
    );
  }

  private closeDefaultInterfaceDependencyGraph(): void {
    this.scanProviderDependencies();
    while (this.spendDefaultInterfaceRegistrationsForKeys()) {
      this.scanProviderDependencies();
    }
  }

  private spendDefaultInterfaceRegistrationsForKeys(): boolean {
    const registered = new Set(this.#resolverSlots.map(row => frameworkDiKeyAtSource(this.sourceProject, row.key.source)?.id));
    let added = false;
    for (const dependency of this.#dependencies) {
      if (dependency.access !== "get" && dependency.access !== "resolve") continue;
      const key = frameworkDiKeyAtSource(this.sourceProject, dependency.dependencyKey.source);
      if (!key || registered.has(key.id) || this.#checkedDefaultInterfaceKeys.has(key.id)) continue;
      this.#checkedDefaultInterfaceKeys.add(key.id);
      if (this.spendInterfaceDefault(key, "framework:createInterface-defaults", [key.packageId, key.interfaceKey], false)) added = true;
    }
    return added;
  }

  private spendInterfaceDefault(key: FrameworkDiKeyRow, owner: string, path: readonly string[], explicitlyRegistered: boolean): boolean {
    const providers = readFrameworkDiIndex(this.sourceProject).relationships.filter(row =>
      key.defaultRegistrationAtomIds.includes(row.id) && row.strategy !== undefined &&
      (row.relation === FrameworkRelationshipRelation.ProvidesKey || row.relation === FrameworkRelationshipRelation.AliasesKey));
    const provider = providers[0];
    const syntax = provider && sourceNodeForDiRange(this.sourceProject, provider.source);
    if (providers.length !== 1 || provider?.closure !== FrameworkRelationshipClosure.Exact || !provider.strategy || !syntax) {
      if (explicitlyRegistered || providers.length > 0) {
        this.open(owner, `Interface ${key.interfaceKey} has no single proven default registration.`, key.source);
      }
      return false;
    }
    const ref = valueRefForEndpoint(provider.to);
    const admission = this.admit(owner, "interface-default", ref, path, syntax);
    this.addResolverSlot(admission.id, new FrameworkDiValueRef("interface", key.interfaceKey, key.source), ref,
      provider.strategy, "di-key-provider", explicitlyRegistered ? FrameworkRelationshipClosure.Exact : FrameworkRelationshipClosure.Modeled,
      provider.source);
    return true;
  }

  private admit(
    owner: string,
    kind: FrameworkDiAdmissionKind,
    value: FrameworkDiValueRef,
    path: readonly string[],
    node: ts.Node,
  ): FrameworkDiRegistrationAdmission {
    const admission = new FrameworkDiRegistrationAdmission(
      `framework-di-world:admission:${++this.#admissionSequence}`,
      owner,
      kind,
      value,
      path,
      sourceRangeForOptionalNode(this.sourceProject, node),
      `${owner} admits ${value.name} through ${kind}.`,
    );
    this.#admissions.push(admission);
    return admission;
  }

  private addResolverSlot(
    admissionId: string,
    key: FrameworkDiValueRef,
    provider: FrameworkDiValueRef,
    strategy: FrameworkDiResolverStrategy,
    role: FrameworkDiResolverSlotRole,
    closure: FrameworkRelationshipClosure,
    source: SourceRange | undefined,
  ): FrameworkDiResolverSlot {
    const slot = new FrameworkDiResolverSlot(
      `framework-di-world:resolver:${++this.#slotSequence}`,
      key,
      provider,
      strategy,
      role,
      admissionId,
      closure,
      source,
      resolverSlotSummary(key, provider, strategy, role),
    );
    this.#resolverSlots.push(slot);
    return slot;
  }

  private addResourceSlot(
    admissionId: string,
    key: FrameworkDiValueRef,
    resource: FrameworkDiValueRef,
    source: SourceRange | undefined,
  ): FrameworkDiResourceSlot {
    const parsedKey = parseResourceKey(key.name);
    const resourceKind = parsedKey?.kind ?? key.kind;
    const resourceName = parsedKey?.name ?? key.name;
    const slot = new FrameworkDiResourceSlot(
      `framework-di-world:resource:${++this.#slotSequence}`,
      key,
      resource,
      resourceKind,
      resourceName,
      resourceInstanceLifetime(resourceKind),
      admissionId,
      source,
      `${resource.name} registers resource key ${key.name} with ${resourceInstanceLifetime(resourceKind)} instance lifetime.`,
    );
    this.#resourceSlots.push(slot);
    return slot;
  }

  private open(owner: string, reason: string, source: SourceRange | undefined): void {
    this.#opens.push(
      new FrameworkDiWorldOpen(
        `framework-di-world:open:${++this.#openSequence}`,
        owner,
        reason,
        source,
      ),
    );
  }

  private scanProviderDependencies(): void {
    for (const slot of this.#resolverSlots) {
      if (
        slot.strategy !== FrameworkDiResolverStrategy.Singleton &&
        slot.strategy !== FrameworkDiResolverStrategy.Transient
      ) {
        continue;
      }
      const declaration = classDeclarationForSource(this.sourceProject, slot.provider.source);
      if (declaration === null) {
        continue;
      }
      const scanKey = `${slot.id}:${slot.provider.name}`;
      if (this.#dependencyScanKeys.has(scanKey)) {
        continue;
      }
      this.#dependencyScanKeys.add(scanKey);
      const environment = classEnvironmentForDeclaration(this.sourceProject, declaration);
      this.scanClassDependencies(slot, declaration, environment, [slot.provider.name]);
    }
  }

  private scanClassDependencies(
    slot: FrameworkDiResolverSlot,
    declaration: ts.ClassLikeDeclaration,
    environment: EvaluationEnvironment,
    path: readonly string[],
    containerParameterNames: ReadonlySet<string> = new Set(),
  ): void {
    const classScope = new FrameworkDiContainerScanScope(
      containerParameterNames,
      containerPropertyNames(this.sourceProject, declaration),
    );
    for (const member of declaration.members) {
      if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
        this.scanDependencyExpression(slot, member.initializer, environment, path, classScope);
        continue;
      }
      if (isFunctionBodyClassMember(member)) {
        const localContainers = classScope.clone();
        for (const parameter of member.parameters) {
          if (
            ts.isIdentifier(parameter.name) &&
            (parameter.name.text === "container" ||
              parameter.name.text === "c" ||
              nodeTypeIsContainerLike(this.sourceProject, parameter))
          ) {
            localContainers.names.add(parameter.name.text);
          }
        }
        collectLocalContainerBindings(this.sourceProject, member.body, localContainers);
        const memberName = ts.isConstructorDeclaration(member)
          ? "constructor"
          : propertyNameText(member.name) ?? "method";
        this.scanDependencyExpression(slot, member.body, environment, [...path, memberName], localContainers);
      }
    }
  }

  private scanDependencyExpression(
    slot: FrameworkDiResolverSlot,
    node: ts.Node,
    environment: EvaluationEnvironment,
    path: readonly string[],
    containerScope: FrameworkDiContainerScanScope,
    visitedFunctions: Set<string> = new Set(),
  ): void {
    const visit = (current: ts.Node): void => {
      if (ts.isFunctionLike(current) && current !== node) {
        return;
      }
      if (ts.isCallExpression(current)) {
        this.recordDependencyCall(slot, current, environment, path, containerScope);
        this.followFunctionCall(
          slot,
          current,
          environment,
          path,
          containerScope,
          visitedFunctions,
        );
      }
      if (ts.isNewExpression(current)) {
        this.followNewExpression(slot, current, environment, path, containerScope);
      }
      ts.forEachChild(current, visit);
    };
    visit(node);
  }

  private recordDependencyCall(
    slot: FrameworkDiResolverSlot,
    call: ts.CallExpression,
    environment: EvaluationEnvironment,
    path: readonly string[],
    containerScope: FrameworkDiContainerScanScope,
  ): void {
    const expression = unwrapExpression(call.expression);
    if (kernelExportName(this.sourceProject, expression) === "resolve") {
      for (const argument of call.arguments) {
        if (ts.isSpreadElement(argument)) {
          this.addVariableDependency(slot, argument.expression, "resolve", path, call, "Spread dependency keys are not individually known.");
          continue;
        }
        const { keyExpression, access } = dependencyArgumentForResolve(this.sourceProject, argument);
        this.addDependency(slot, keyExpression, environment, access, path, call);
      }
      return;
    }
    if (!ts.isPropertyAccessExpression(expression)) {
      return;
    }
    const resourceAccess = resourceStaticDependencyForCall(
      this.sourceProject,
      call,
      expression,
      containerScope,
    );
    if (resourceAccess !== null) {
      this.addDependency(
        slot,
        resourceAccess.keyExpression,
        environment,
        resourceAccess.access,
        path,
        call,
      );
      return;
    }
    const access = containerAccessForMember(expression.name.text);
    if (
      access === null ||
      !isContainerLikeReceiver(this.sourceProject, expression.expression, containerScope)
    ) {
      return;
    }
    const keyArgument = call.arguments[0];
    if (keyArgument === undefined || ts.isSpreadElement(keyArgument)) {
      return;
    }
    this.addDependency(slot, keyArgument, environment, access, path, call);
  }

  private followNewExpression(
    slot: FrameworkDiResolverSlot,
    expression: ts.NewExpression,
    environment: EvaluationEnvironment,
    path: readonly string[],
    containerScope: FrameworkDiContainerScanScope,
  ): void {
    const target = classValueForNewExpression(this.sourceProject, expression, environment);
    if (target === null || target.declaration === expression.parent) {
      return;
    }
    const constructor = target.declaration.members.find(ts.isConstructorDeclaration);
    if (constructor === undefined || constructor.body === undefined) {
      return;
    }
    const nestedContainerNames = new Set<string>();
    constructor.parameters.forEach((parameter, index) => {
      const argument = expression.arguments?.[index];
      const unwrappedArgument =
        argument === undefined || ts.isSpreadElement(argument)
          ? null
          : unwrapExpression(argument);
      if (
        unwrappedArgument !== null &&
        ts.isIdentifier(unwrappedArgument) &&
        containerScope.names.has(unwrappedArgument.text) &&
        ts.isIdentifier(parameter.name)
      ) {
        nestedContainerNames.add(parameter.name.text);
      }
    });
    if (nestedContainerNames.size === 0) {
      return;
    }
    const name = target.declaration.name?.text ?? expression.expression.getText(expression.getSourceFile());
    this.scanDependencyExpression(
      slot,
      constructor.body,
      target.environment,
      [...path, `new:${name}`, "constructor"],
      new FrameworkDiContainerScanScope(nestedContainerNames),
    );
  }

  private followFunctionCall(
    slot: FrameworkDiResolverSlot,
    call: ts.CallExpression,
    environment: EvaluationEnvironment,
    path: readonly string[],
    containerScope: FrameworkDiContainerScanScope,
    visitedFunctions: Set<string>,
  ): void {
    const target = localFunctionValueForCall(
      this.sourceProject,
      call,
      environment,
      slot.provider.source,
    );
    const body = target?.declaration.body;
    if (target === null || body === undefined || !ts.isBlock(body)) {
      return;
    }
    const functionKey = `${slot.id}:${target.declaration.getSourceFile().fileName}:${target.declaration.getStart()}`;
    if (visitedFunctions.has(functionKey)) {
      return;
    }
    visitedFunctions.add(functionKey);
    const frame = target.environment.clone(`${slot.provider.name}:call`);
    const localContainers = new FrameworkDiContainerScanScope();
    target.declaration.parameters.forEach((parameter, index) => {
      if (!ts.isIdentifier(parameter.name)) {
        return;
      }
      const argument = call.arguments[index];
      const value =
        argument === undefined || ts.isSpreadElement(argument)
          ? new EvaluationUnknownValue("Function argument is not statically visible.", parameter)
          : this.#evaluator.evaluateExpressionInEnvironment(
              argument,
              environment,
              slot.provider.name,
            ).value;
      frame.initializeBinding(
        parameter.name.text,
        value,
        EvaluationBindingKind.Parameter,
        true,
        parameter,
      );
      if (
        argument !== undefined &&
        !ts.isSpreadElement(argument) &&
        isContainerLikeExpression(this.sourceProject, argument, containerScope)
      ) {
        localContainers.names.add(parameter.name.text);
      }
    });
    collectLocalContainerBindings(this.sourceProject, body, localContainers);
    const name = functionNameText(target.declaration) ?? "function";
    this.scanDependencyExpression(
      slot,
      body,
      frame,
      [...path, `call:${name}`],
      localContainers,
      visitedFunctions,
    );
  }

  private addDependency(
    slot: FrameworkDiResolverSlot,
    keyExpression: ts.Expression,
    environment: EvaluationEnvironment,
    access: FrameworkDiDependencyAccess,
    path: readonly string[],
    sourceNode: ts.Node,
  ): void {
    const value = this.#evaluator.evaluateExpressionInEnvironment(
      keyExpression,
      environment,
      slot.provider.name,
    ).value;
    const key = dependencyKeyRefForValue(
      this.sourceProject,
      value,
      keyExpression,
    );
    if (key === null) {
      this.addVariableDependency(
        slot,
        keyExpression,
        access,
        path,
        sourceNode,
        value.kind === EvaluationValueKind.Unknown
          ? value.reason
          : "Dependency key expression did not reduce to a stable module key.",
      );
      return;
    }
    const sourceFile = keyExpression.getSourceFile();
    const callSite = ts.isCallExpression(sourceNode)
      ? readTypeScriptCallSiteEntry(this.sourceProject, sourceFile, sourceNode)
      : null;
    const argument = readTypeScriptExpressionFact(
      this.sourceProject,
      sourceFile,
      keyExpression,
    );
    this.#dependencies.push(
      new FrameworkDiDependencyRow(
        `framework-di-world:dependency:${++this.#dependencySequence}`,
        slot.id,
        slot.key,
        slot.provider,
        key,
        access,
        path,
        sourceRangeForOptionalNode(this.sourceProject, sourceNode),
        callSite ?? undefined,
        argument,
        sourceRangeForOptionalNode(this.sourceProject, keyExpression),
        `${slot.provider.name} ${access} dependency on ${key.name}.`,
      ),
    );
  }

  private addVariableDependency(
    slot: FrameworkDiResolverSlot,
    keyExpression: ts.Expression,
    access: FrameworkDiDependencyAccess,
    path: readonly string[],
    sourceNode: ts.Node,
    reason: string,
  ): void {
    const sourceFile = keyExpression.getSourceFile();
    const callSite = ts.isCallExpression(sourceNode)
      ? readTypeScriptCallSiteEntry(this.sourceProject, sourceFile, sourceNode)
      : null;
    const argument = readTypeScriptExpressionFact(
      this.sourceProject,
      sourceFile,
      keyExpression,
    );
    const variableKey = new FrameworkDiVariableKeyRef(
      argument?.text ?? keyExpression.getText(sourceFile),
      argument?.symbolName ?? null,
      argument?.type,
      argument?.apparentType,
      sourceRangeForOptionalNode(this.sourceProject, keyExpression),
    );
    this.#variableDependencies.push(
      new FrameworkDiVariableDependencyRead(
        `framework-di-world:variable-dependency:${++this.#dependencySequence}`,
        slot.id,
        slot.key,
        slot.provider,
        access,
        variableKey,
        reason,
        path,
        sourceRangeForOptionalNode(this.sourceProject, sourceNode),
        callSite ?? undefined,
        argument,
        sourceRangeForOptionalNode(this.sourceProject, keyExpression),
        `${slot.provider.name} ${access} uses variable-carried key/type ${variableKey.expressionText}.`,
      ),
    );
  }
}

function containsRegisterCall(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  if (ts.isCallExpression(node) && propertyOrIdentifierName(node.expression) === "register") return true;
  return ts.forEachChild(node, child => containsRegisterCall(child) || undefined) === true;
}

function mayChangeRegistrationContinuation(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  return ts.forEachChild(node, child => mayChangeRegistrationContinuation(child) || undefined) === true;
}

function dependencyKeyRefForValue(
  sourceProject: SourceProject,
  value: EvaluationValue,
  expression: ts.Expression,
): FrameworkDiValueRef | null {
  if (value.kind !== EvaluationValueKind.Unknown) {
    return valueRefForValue(sourceProject, value, expression);
  }
  return staticDependencyKeyRefFromChecker(sourceProject, expression);
}

function staticDependencyKeyRefFromChecker(
  sourceProject: SourceProject,
  expression: ts.Expression,
): FrameworkDiValueRef | null {
  const current = unwrapExpression(expression);
  if (!ts.isIdentifier(current)) {
    return null;
  }
  const symbol = resolvedSymbolAtLocation(sourceProject, current);
  const declaration = preferredSymbolDeclaration(symbol);
  if (symbol === null || declaration === null || !isModuleScopeDeclaration(declaration)) {
    return null;
  }
  const source = sourceRangeForOptionalNode(sourceProject, declaration);
  const typeText = sourceProject.checker.typeToString(
    sourceProject.checker.getTypeAtLocation(current),
  );
  if (typeText.startsWith("InterfaceSymbol<")) {
    return new FrameworkDiValueRef("interface", current.text, source);
  }
  if (
    (symbol.flags & ts.SymbolFlags.Class) !== 0 ||
    ts.isClassDeclaration(declaration)
  ) {
    return new FrameworkDiValueRef("class", current.text, source);
  }
  if (
    (symbol.flags & ts.SymbolFlags.Function) !== 0 ||
    ts.isFunctionDeclaration(declaration)
  ) {
    return new FrameworkDiValueRef("function", current.text, source);
  }
  return null;
}

function resolvedSymbolAtLocation(
  sourceProject: SourceProject,
  node: ts.Node,
): ts.Symbol | null {
  const symbol = sourceProject.checker.getSymbolAtLocation(node);
  if (symbol === undefined) {
    return null;
  }
  if ((symbol.flags & ts.SymbolFlags.Alias) === 0) {
    return symbol;
  }
  return sourceProject.checker.getAliasedSymbol(symbol);
}

function preferredSymbolDeclaration(symbol: ts.Symbol | null): ts.Declaration | null {
  const declarations = symbol?.getDeclarations() ?? [];
  return (
    declarations.find(
      (declaration) => !declaration.getSourceFile().isDeclarationFile,
    ) ??
    declarations[0] ??
    null
  );
}

function isModuleScopeDeclaration(declaration: ts.Declaration): boolean {
  if (ts.isVariableDeclaration(declaration)) {
    const statement = declaration.parent.parent;
    return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
  }
  if (
    ts.isClassDeclaration(declaration) ||
    ts.isFunctionDeclaration(declaration) ||
    ts.isInterfaceDeclaration(declaration) ||
    ts.isEnumDeclaration(declaration)
  ) {
    return ts.isSourceFile(declaration.parent);
  }
  return false;
}

function isContainerRegisterCall(call: ts.CallExpression): boolean {
  const expression = unwrapExpression(call.expression);
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "register" &&
    !ts.isCallExpression(unwrapExpression(expression.expression))
  );
}

function isRegistrationProductRegisterCall(project: SourceProject, call: ts.CallExpression): call is ts.CallExpression & {
  readonly expression: ts.PropertyAccessExpression & { readonly expression: ts.CallExpression };
} {
  const expression = unwrapExpression(call.expression);
  const receiver = ts.isPropertyAccessExpression(expression)
    ? unwrapExpression(expression.expression)
    : null;
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "register" &&
    receiver !== null &&
    ts.isCallExpression(receiver) &&
    frameworkRegistrationFactoryStrategy(project, receiver) !== null
  );
}

function implementationRegisterKey(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): FrameworkDiValueRef | null {
  for (const member of value.declaration.members) {
    if (!isStaticMemberNamed(member, "register") || !ts.isPropertyDeclaration(member) || member.initializer === undefined) {
      continue;
    }
    const initializer = unwrapExpression(member.initializer);
    if (!ts.isCallExpression(initializer) || propertyOrIdentifierName(initializer.expression) !== "createImplementationRegister") {
      continue;
    }
    const keyArgument = initializer.arguments[0];
    if (keyArgument === undefined || ts.isSpreadElement(keyArgument)) {
      continue;
    }
    const keyValue = new StaticEvaluator(sourceProject).evaluateExpressionInEnvironment(
      keyArgument,
      value.environment,
      value.declaration.getSourceFile().fileName,
    ).value;
    return valueRefForValue(sourceProject, keyValue, keyArgument);
  }
  return null;
}

function dynamicRegistrableMetadataKeysForClass(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): readonly FrameworkDiValueRef[] {
  const helperCall = enclosingClassHelperCall(value.declaration);
  if (
    helperCall === null ||
    propertyOrIdentifierName(helperCall.expression) !== "renderer"
  ) {
    return [];
  }
  return implementedDiKeysForClass(sourceProject, value.declaration);
}

function enclosingClassHelperCall(
  declaration: ts.ClassLikeDeclaration,
): ts.CallExpression | null {
  const parent = declaration.parent;
  if (!ts.isCallExpression(parent)) {
    return null;
  }
  return parent.arguments.some(
    (argument) => !ts.isSpreadElement(argument) && unwrapExpression(argument) === declaration,
  )
    ? parent
    : null;
}

function implementedDiKeysForClass(
  sourceProject: SourceProject,
  declaration: ts.ClassLikeDeclaration,
): readonly FrameworkDiValueRef[] {
  const implementedNames = implementedInterfaceNames(declaration);
  if (implementedNames.size === 0) {
    return [];
  }
  return uniqueFirstByKey(
    readFrameworkDiIndex(sourceProject).keys
      .filter(
        (row) =>
          implementedNames.has(row.exportName) ||
          implementedNames.has(row.interfaceKey),
      )
      .map(
        (row) =>
          new FrameworkDiValueRef(
            "interface",
            row.interfaceKey,
            row.source,
          ),
      ),
    (row) => row.name,
  );
}

function implementedInterfaceNames(
  declaration: ts.ClassLikeDeclaration,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const clause of declaration.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ImplementsKeyword) {
      continue;
    }
    for (const type of clause.types) {
      names.add(type.expression.getText(type.getSourceFile()));
    }
  }
  return names;
}

function staticRegisterFunction(value: EvaluationClassValue): EvaluationFunctionValue | null {
  for (const member of value.declaration.members) {
    if (isStaticMemberNamed(member, "register") && ts.isMethodDeclaration(member)) {
      return new EvaluationFunctionValue(member, value.environment, member);
    }
  }
  return null;
}

function staticRegistrableMetadataRegisterFunction(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): EvaluationFunctionValue | null {
  const registry = staticRegistrableMetadataRegistryValue(sourceProject, value);
  return registry === null ? null : registerFunctionForObject(registry);
}

function staticRegistrableMetadataRegistryValue(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): EvaluationValue | null {
  const evaluator = new StaticEvaluator(sourceProject);
  for (const member of value.declaration.members) {
    if (
      !ts.isPropertyDeclaration(member) ||
      member.initializer === undefined ||
      !isStaticClassElement(member)
    ) {
      continue;
    }
    const name = propertyNameText(member.name);
    if (name === "register" || name === "$au") {
      continue;
    }
    const evaluated = evaluator.evaluateExpressionInEnvironment(
      member.initializer,
      value.environment,
      value.declaration.getSourceFile().fileName,
    ).value;
    if (registerFunctionForObject(evaluated) !== null) {
      return evaluated;
    }
    if (evaluated.kind !== EvaluationValueKind.Object) {
      continue;
    }
    for (const property of evaluated.properties.values()) {
      if (registerFunctionForObject(property.value) !== null) {
        return property.value;
      }
    }
  }
  return null;
}

function registerFunctionForObject(
  value: EvaluationValue,
): EvaluationFunctionValue | null {
  if (value.kind !== EvaluationValueKind.Object) {
    return null;
  }
  const register = value.properties.get("register")?.value;
  return register?.kind === EvaluationValueKind.Function ? register : null;
}

function staticAuResourceRef(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): FrameworkDiValueRef | null {
  for (const member of value.declaration.members) {
    if (!isStaticMemberNamed(member, "$au") || !ts.isPropertyDeclaration(member) || member.initializer === undefined) {
      continue;
    }
    const evaluated = new StaticEvaluator(sourceProject).evaluateExpressionInEnvironment(
      member.initializer,
      value.environment,
      value.declaration.getSourceFile().fileName,
    ).value;
    if (evaluated.kind !== EvaluationValueKind.Object) {
      continue;
    }
    const type = stringProperty(evaluated, "type");
    const name = stringProperty(evaluated, "name");
    if (type === null || name === null) {
      continue;
    }
    return new FrameworkDiValueRef(
      "resource",
      resourceKey(type, name),
      sourceRangeForOptionalNode(sourceProject, member),
    );
  }
  return null;
}

function staticDefineResourceRef(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
): FrameworkDiValueRef | null {
  const className = value.declaration.name?.text;
  if (className === undefined) {
    return null;
  }
  for (const member of value.declaration.members) {
    if (!ts.isClassStaticBlockDeclaration(member)) {
      continue;
    }
    for (const statement of member.body.statements) {
      if (!ts.isExpressionStatement(statement)) {
        continue;
      }
      const call = unwrapExpression(statement.expression);
      if (!ts.isCallExpression(call)) {
        continue;
      }
      const helper = propertyOrIdentifierName(call.expression);
      if (helper !== "defineAttribute" && helper !== "defineElement") {
        continue;
      }
      const definitionArgument = call.arguments[0];
      const typeArgument = call.arguments[1];
      if (
        definitionArgument === undefined ||
        typeArgument === undefined ||
        ts.isSpreadElement(definitionArgument) ||
        ts.isSpreadElement(typeArgument) ||
        unwrapExpression(typeArgument).getText(typeArgument.getSourceFile()) !== className
      ) {
        continue;
      }
      const resourceName = resourceNameFromDefinitionArgument(
        sourceProject,
        value,
        definitionArgument,
      );
      if (resourceName === null) {
        continue;
      }
      const kind =
        helper === "defineElement"
          ? "custom-element"
          : resourceDefinitionArgumentIsTemplateController(
              sourceProject,
              value,
              definitionArgument,
            )
          ? "template-controller"
          : "custom-attribute";
      return new FrameworkDiValueRef(
        "resource",
        resourceKey(kind, resourceName),
        sourceRangeForOptionalNode(sourceProject, call),
      );
    }
  }
  return null;
}

function resourceNameFromDefinitionArgument(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
  expression: ts.Expression,
): string | null {
  const unwrapped = unwrapExpression(expression);
  if (ts.isStringLiteralLike(unwrapped)) {
    return unwrapped.text;
  }
  if (ts.isObjectLiteralExpression(unwrapped)) {
    for (const property of unwrapped.properties) {
      if (
        ts.isPropertyAssignment(property) &&
        propertyNameText(property.name) === "name"
      ) {
        const initializer = unwrapExpression(property.initializer);
        if (ts.isStringLiteralLike(initializer)) {
          return initializer.text;
        }
      }
    }
  }
  const evaluated = new StaticEvaluator(sourceProject).evaluateExpressionInEnvironment(
    expression,
    value.environment,
    value.declaration.getSourceFile().fileName,
  ).value;
  return stringProperty(evaluated, "name");
}

function resourceDefinitionArgumentIsTemplateController(
  sourceProject: SourceProject,
  value: EvaluationClassValue,
  expression: ts.Expression,
): boolean {
  const unwrapped = unwrapExpression(expression);
  if (ts.isObjectLiteralExpression(unwrapped)) {
    for (const property of unwrapped.properties) {
      if (
        ts.isPropertyAssignment(property) &&
        propertyNameText(property.name) === "isTemplateController" &&
        property.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        return true;
      }
    }
  }
  const evaluated = new StaticEvaluator(sourceProject).evaluateExpressionInEnvironment(
    expression,
    value.environment,
    value.declaration.getSourceFile().fileName,
  ).value;
  return booleanProperty(evaluated, "isTemplateController") === true;
}

function resourceKey(kind: string, name: string): string {
  return `au:resource:${kind}:${name}`;
}

function parseResourceKey(
  key: string,
): { readonly kind: string; readonly name: string } | null {
  const parts = key.split(":");
  if (parts.length === 4 && parts[0] === "au" && parts[1] === "resource") {
    const kind = parts[2];
    const name = parts[3];
    return kind === undefined || name === undefined ? null : { kind, name };
  }
  if (parts.length === 2) {
    const kind = parts[0];
    const name = parts[1];
    return kind === undefined || name === undefined ? null : { kind, name };
  }
  return null;
}

function resourceInstanceLifetime(
  resourceKind: string,
): FrameworkResourceInstanceLifetime {
  return FrameworkResourceRuntimePolicy.forRegisteredResourceKind(resourceKind)
    .instanceLifetime;
}

function resolverSlotSummary(
  key: FrameworkDiValueRef,
  provider: FrameworkDiValueRef,
  strategy: FrameworkDiResolverStrategy,
  role: FrameworkDiResolverSlotRole,
): string {
  if (role === "resource-type-factory") {
    return `${provider.name} is registered as the resource type/factory carrier for ${key.name}; template resource instances are created through container.invoke.`;
  }
  return `${key.name} resolves through ${strategy} provider ${provider.name}.`;
}

function classValueForNewExpression(
  sourceProject: SourceProject,
  expression: ts.NewExpression,
  environment: EvaluationEnvironment,
): EvaluationClassValue | null {
  const target = unwrapExpression(expression.expression);
  if (ts.isIdentifier(target)) {
    const value = environment.readValue(target.text);
    if (value?.kind === EvaluationValueKind.Class) {
      return value;
    }
  }
  const symbol = sourceProject.checker.getSymbolAtLocation(target);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  return declaration !== undefined && ts.isClassLike(declaration)
    ? new EvaluationClassValue(declaration, classEnvironmentForDeclaration(sourceProject, declaration), declaration)
    : null;
}

function localFunctionValueForCall(
  sourceProject: SourceProject,
  call: ts.CallExpression,
  environment: EvaluationEnvironment,
  providerSource: SourceRange | undefined,
): EvaluationFunctionValue | null {
  const expression = unwrapExpression(call.expression);
  if (!ts.isIdentifier(expression)) {
    return null;
  }
  const value = environment.readValue(expression.text);
  const candidate =
    value?.kind === EvaluationValueKind.Function
      ? value
      : functionValueForSymbol(sourceProject, expression);
  if (candidate === null || providerSource === undefined) {
    return null;
  }
  return sameSourceFilePath(
    candidate.declaration.getSourceFile().fileName,
    providerSource.filePath,
  )
    ? candidate
    : null;
}

function functionValueForSymbol(
  sourceProject: SourceProject,
  expression: ts.Identifier,
): EvaluationFunctionValue | null {
  const symbol = sourceProject.checker.getSymbolAtLocation(expression);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (
    declaration === undefined ||
    (!ts.isFunctionDeclaration(declaration) &&
      !ts.isFunctionExpression(declaration) &&
      !ts.isArrowFunction(declaration))
  ) {
    return null;
  }
  return new EvaluationFunctionValue(
    declaration,
    functionEnvironmentForDeclaration(sourceProject, declaration),
    declaration,
  );
}

function functionEnvironmentForDeclaration(
  sourceProject: SourceProject,
  declaration: ts.FunctionLikeDeclaration,
): EvaluationEnvironment {
  const sourceFile = declaration.getSourceFile();
  const boot = readFrameworkModuleBootIndex(sourceProject);
  const identity = requiredSourceFileIdentity(sourceProject, sourceFile);
  const packageId = identity.packageId;
  if (packageId !== undefined && packageId !== null) {
    const packageBoot = boot.readPackage(packageId);
    const moduleKey = identity.repoPath;
    const result = packageBoot?.evaluator.evaluateModule(moduleKey);
    if (result !== undefined && result !== null) {
      return result.environment;
    }
  }
  return new EvaluationEnvironment(sourceFile.fileName);
}

function classEnvironmentForDeclaration(
  sourceProject: SourceProject,
  declaration: ts.ClassLikeDeclaration,
): EvaluationEnvironment {
  const sourceFile = declaration.getSourceFile();
  const boot = readFrameworkModuleBootIndex(sourceProject);
  const identity = requiredSourceFileIdentity(sourceProject, sourceFile);
  const packageId = identity.packageId;
  if (packageId !== undefined && packageId !== null) {
    const packageBoot = boot.readPackage(packageId);
    const moduleKey = identity.repoPath;
    const result = packageBoot?.evaluator.evaluateModule(moduleKey);
    const className = declaration.name?.text;
    const classValue = className === undefined ? null : result?.environment.readValue(className);
    if (classValue?.kind === EvaluationValueKind.Class) {
      return classValue.environment;
    }
    if (result !== undefined && result !== null) {
      return result.environment;
    }
  }
  return new EvaluationEnvironment(sourceFile.fileName);
}

function sameSourceFilePath(left: string, right: string): boolean {
  return left.replace(/\\/gu, "/") === right.replace(/\\/gu, "/");
}

function classDeclarationForSource(
  sourceProject: SourceProject,
  source: SourceRange | undefined,
): ts.ClassLikeDeclaration | null {
  if (source === undefined) {
    return null;
  }
  const sourceFile = sourceProject.readSourceFile(source.filePath);
  if (sourceFile === null) {
    return null;
  }
  const position = sourceFile.getPositionOfLineAndCharacter(
    source.start.line,
    source.start.character,
  );
  let found: ts.ClassLikeDeclaration | null = null;
  let symbolBacked: ts.ClassLikeDeclaration | null = null;
  const visit = (node: ts.Node): void => {
    if (found !== null) {
      return;
    }
    if (ts.isClassLike(node) && node.getStart(sourceFile) === position) {
      found = node;
      return;
    }
    if (
      symbolBacked === null &&
      node.getStart(sourceFile) === position &&
      (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node))
    ) {
      const symbol = sourceProject.checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (declaration !== undefined && ts.isClassLike(declaration)) {
        symbolBacked = declaration;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found ?? symbolBacked;
}

function valueRefForEndpoint(
  endpoint: FrameworkRelationshipEndpoint,
): FrameworkDiValueRef {
  switch (endpoint.kind) {
    case FrameworkRelationshipEndpointKind.DiKey:
      return new FrameworkDiValueRef("interface", endpoint.name, endpoint.source);
    case FrameworkRelationshipEndpointKind.Expression:
    case FrameworkRelationshipEndpointKind.Symbol:
      return new FrameworkDiValueRef("class", endpoint.name, endpoint.source);
    case FrameworkRelationshipEndpointKind.Resource:
      return new FrameworkDiValueRef("resource", endpoint.name, endpoint.source);
    case FrameworkRelationshipEndpointKind.RegistryExport:
    case FrameworkRelationshipEndpointKind.RegistrationCatalog:
      return new FrameworkDiValueRef("registry", endpoint.name, endpoint.source);
    default:
      return new FrameworkDiValueRef("value", endpoint.name, endpoint.source);
  }
}

function valueRefForValue(
  sourceProject: SourceProject,
  value: EvaluationValue,
  expression: ts.Node,
): FrameworkDiValueRef {
  const key = frameworkDiKeyAtSource(sourceProject, sourceRangeForOptionalNode(sourceProject, expression));
  if (key !== null) {
    return new FrameworkDiValueRef("interface", key.interfaceKey, key.source);
  }
  const source =
    sourceRangeForValue(sourceProject, value) ??
    sourceRangeForOptionalNode(sourceProject, expression);
  switch (value.kind) {
    case EvaluationValueKind.Class:
      return new FrameworkDiValueRef(
        value.declaration.name === undefined ? "class-expression" : "class",
        value.declaration.name?.text ?? expression.getText(expression.getSourceFile()),
        source,
      );
    case EvaluationValueKind.Object:
      if (isInterfaceSymbolValue(value)) {
        return new FrameworkDiValueRef(
          "interface",
          interfaceFriendlyName(value) ?? expression.getText(expression.getSourceFile()),
          source,
        );
      }
      return new FrameworkDiValueRef(
        value.properties.has("register") ? "registry" : "object",
        expression.getText(expression.getSourceFile()),
        source,
      );
    case EvaluationValueKind.Function:
      const name = functionNameText(value.declaration);
      return new FrameworkDiValueRef(
        name === null ? "function-expression" : "function",
        name ?? expression.getText(expression.getSourceFile()),
        source,
      );
    case EvaluationValueKind.String:
      return new FrameworkDiValueRef("value", value.value, source);
    case EvaluationValueKind.Unknown: {
      const symbol = sourceProject.checker.getSymbolAtLocation(expression);
      return new FrameworkDiValueRef(
        "unknown",
        symbol?.getName() ?? expression.getText(expression.getSourceFile()),
        source,
      );
    }
    default:
      return new FrameworkDiValueRef(
        "value",
        expression.getText(expression.getSourceFile()),
        source,
      );
  }
}

function sourceNodeForValue(value: EvaluationValue): ts.Node | null {
  return "node" in value ? value.node : null;
}

function sourceRangeForValue(
  sourceProject: SourceProject,
  value: EvaluationValue,
): SourceRange | undefined {
  const node = sourceNodeForValue(value);
  return node === null ? undefined : sourceRangeForOptionalNode(sourceProject, node);
}

function sourceRangeForOptionalNode(
  sourceProject: SourceProject,
  node: ts.Node | undefined,
): SourceRange | undefined {
  if (node === undefined) {
    return undefined;
  }
  const sourceFile = node.getSourceFile();
  const file = requiredSourceFileIdentity(sourceProject, sourceFile);
  return sourceRangeForSourceFileNode(file.repoPath, sourceFile, node);
}

function isStaticMemberNamed(member: ts.ClassElement, name: string): boolean {
  return (
    isStaticClassElement(member) &&
    propertyNameText((member as { readonly name?: ts.PropertyName }).name) === name
  );
}

function isStaticClassElement(member: ts.ClassElement): boolean {
  return (
    ts.canHaveModifiers(member) &&
    ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword) === true
  );
}

type FunctionBodyClassMember =
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFunctionBodyClassMember(
  member: ts.ClassElement,
): member is FunctionBodyClassMember & { readonly body: ts.Block } {
  return (
    (ts.isMethodDeclaration(member) ||
      ts.isConstructorDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member)) &&
    member.body !== undefined
  );
}

function containerPropertyNames(
  sourceProject: SourceProject,
  declaration: ts.ClassLikeDeclaration,
): readonly string[] {
  const properties = new Set<string>();
  for (const member of declaration.members) {
    if (ts.isPropertyDeclaration(member)) {
      const name = propertyNameText(member.name);
      if (
        name !== null &&
        (nodeTypeIsContainerLike(sourceProject, member) ||
          (member.initializer !== undefined &&
            isContainerLikeExpression(
              sourceProject,
              member.initializer,
              new FrameworkDiContainerScanScope(),
            )))
      ) {
        properties.add(name);
      }
    }
    if (isFunctionBodyClassMember(member)) {
      const scope = new FrameworkDiContainerScanScope([], properties);
      collectLocalContainerBindings(sourceProject, member.body, scope);
      for (const property of scope.properties) {
        properties.add(property);
      }
    }
  }
  return [...properties];
}

function collectLocalContainerBindings(
  sourceProject: SourceProject,
  node: ts.Node,
  scope: FrameworkDiContainerScanScope,
): void {
  const visit = (current: ts.Node): void => {
    if (ts.isFunctionLike(current) && current !== node) {
      return;
    }
    if (ts.isVariableDeclaration(current) && current.initializer !== undefined) {
      if (
        ts.isIdentifier(current.name) &&
        isContainerLikeExpression(sourceProject, current.initializer, scope)
      ) {
        scope.names.add(current.name.text);
      }
    }
    if (ts.isBinaryExpression(current) && isAssignmentOperator(current.operatorToken.kind)) {
      const rightIsContainer = isContainerLikeExpression(sourceProject, current.right, scope);
      if (rightIsContainer && ts.isIdentifier(current.left)) {
        scope.names.add(current.left.text);
      }
      if (rightIsContainer && isThisPropertyAccess(current.left)) {
        scope.properties.add(current.left.name.text);
      }
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
}

interface ResolveDependencyArgument {
  readonly keyExpression: ts.Expression;
  readonly access: FrameworkDiDependencyAccess;
}

// Only unwrap the kernel's own resolver factories. A local helper can
// choose a different key from the argument it was given.
function kernelExportName(project: SourceProject, expression: ts.Expression): string | null {
  const target = unwrapExpression(expression);
  const name = ts.isPropertyAccessExpression(target) ? target.name : target;
  if (!ts.isIdentifier(name)) return null;
  const symbol = resolvedSymbolAtLocation(project, name);
  const declaration = preferredSymbolDeclaration(symbol);
  if (!symbol || !declaration || !isModuleScopeDeclaration(declaration)) return null;
  const owner = project.sourceFileIdentity(declaration.getSourceFile())?.packageId;
  return owner && readAureliaFrameworkPackageNames(project).get(owner) === "@aurelia/kernel"
    ? symbol.getName() : null;
}

const kernelResolverFactories = new Set([
  "all", "allResources", "last", "lazy", "optional", "factory", "own", "resource", "optionalResource",
  "newInstanceForScope", "newInstanceOf", "transient", "singleton",
]);

function dependencyArgumentForResolve(
  project: SourceProject,
  argument: ts.Expression,
): ResolveDependencyArgument {
  const unwrapped = unwrapExpression(argument);
  if (ts.isCallExpression(unwrapped)) {
    const wrapper = kernelExportName(project, unwrapped.expression);
    const keyExpression = unwrapped.arguments[0];
    if (wrapper && kernelResolverFactories.has(wrapper) && keyExpression && !ts.isSpreadElement(keyExpression)) {
      return { keyExpression, access: wrapper === "all" || wrapper === "allResources" ? "get-all" : "resolve" };
    }
  }
  return { keyExpression: argument, access: "resolve" };
}

function functionNameText(declaration: ts.FunctionLikeDeclaration): string | null {
  const name = declaration.name;
  return name === undefined ? null : propertyNameText(name);
}

function isInterfaceSymbolValue(value: EvaluationValue): boolean {
  if (value.kind !== EvaluationValueKind.Object) {
    return false;
  }
  const marker = value.properties.get("$isInterface")?.value;
  return marker?.kind === EvaluationValueKind.Boolean && marker.value;
}

function interfaceFriendlyName(value: EvaluationValue): string | null {
  if (value.kind !== EvaluationValueKind.Object) {
    return null;
  }
  const friendly = value.properties.get("friendlyName")?.value;
  return friendly?.kind === EvaluationValueKind.String ? friendly.value : null;
}

function stringProperty(value: EvaluationValue, key: string): string | null {
  if (value.kind !== EvaluationValueKind.Object) {
    return null;
  }
  const property = value.properties.get(key)?.value;
  return property?.kind === EvaluationValueKind.String ? property.value : null;
}

function booleanProperty(value: EvaluationValue, key: string): boolean | null {
  if (value.kind !== EvaluationValueKind.Object) {
    return null;
  }
  const property = value.properties.get(key)?.value;
  return property?.kind === EvaluationValueKind.Boolean ? property.value : null;
}

function containerAccessForMember(name: string): FrameworkDiDependencyAccess | null {
  switch (name) {
    case "get":
      return "get";
    case "getAll":
      return "get-all";
    case "getResolver":
      return "get-resolver";
    case "has":
      return "has";
    case "find":
      return "find";
    case "invoke":
      return "invoke";
    default:
      return null;
  }
}

interface ResourceStaticDependency {
  readonly keyExpression: ts.Expression;
  readonly access: FrameworkDiDependencyAccess;
}

const RESOURCE_STATIC_LOOKUP_NAMES = new Set([
  "BindingBehavior",
  "BindingCommand",
  "CustomAttribute",
  "CustomElement",
  "ValueConverter",
]);

function resourceStaticDependencyForCall(
  sourceProject: SourceProject,
  call: ts.CallExpression,
  expression: ts.PropertyAccessExpression,
  containerScope: FrameworkDiContainerScanScope,
): ResourceStaticDependency | null {
  const firstArgument = call.arguments[0];
  if (
    firstArgument === undefined ||
    ts.isSpreadElement(firstArgument) ||
    !isContainerLikeExpression(sourceProject, firstArgument, containerScope)
  ) {
    return null;
  }
  const receiver = unwrapExpression(expression.expression);
  const receiverName = ts.isIdentifier(receiver) ? receiver.text : null;
  if (
    receiverName === null ||
    !RESOURCE_STATIC_LOOKUP_NAMES.has(receiverName)
  ) {
    return null;
  }
  switch (expression.name.text) {
    case "find":
      return { keyExpression: receiver, access: "find" };
    case "get":
      return { keyExpression: receiver, access: "get" };
    default:
      return null;
  }
}

function isContainerLikeReceiver(
  sourceProject: SourceProject,
  expression: ts.Expression,
  containerScope: FrameworkDiContainerScanScope,
): boolean {
  return isContainerLikeExpression(sourceProject, expression, containerScope);
}

function isContainerLikeExpression(
  sourceProject: SourceProject,
  expression: ts.Expression,
  containerScope: FrameworkDiContainerScanScope,
): boolean {
  const current = unwrapExpression(expression);
  if (ts.isIdentifier(current)) {
    return (
      containerScope.names.has(current.text) ||
      nodeTypeIsContainerLike(sourceProject, current)
    );
  }
  if (isThisPropertyAccess(current)) {
    return (
      containerScope.properties.has(current.name.text) ||
      nodeTypeIsContainerLike(sourceProject, current)
    );
  }
  if (ts.isPropertyAccessExpression(current)) {
    if (current.name.text === "root") {
      return isContainerLikeExpression(sourceProject, current.expression, containerScope);
    }
    return nodeTypeIsContainerLike(sourceProject, current);
  }
  if (ts.isBinaryExpression(current) && isAssignmentOperator(current.operatorToken.kind)) {
    return isContainerLikeExpression(sourceProject, current.right, containerScope);
  }
  if (ts.isCallExpression(current) && isResolveIContainerCall(sourceProject, current)) {
    return true;
  }
  if (ts.isCallExpression(current)) {
    return nodeTypeIsContainerLike(sourceProject, current);
  }
  return false;
}

function isResolveIContainerCall(project: SourceProject, call: ts.CallExpression): boolean {
  return call.arguments.length === 1 &&
    kernelExportName(project, call.expression) === "resolve" &&
    kernelExportName(project, call.arguments[0]!) === "IContainer";
}

function isThisPropertyAccess(
  expression: ts.Expression,
): expression is ts.PropertyAccessExpression {
  const current = unwrapExpression(expression);
  return (
    ts.isPropertyAccessExpression(current) &&
    current.expression.kind === ts.SyntaxKind.ThisKeyword
  );
}

function nodeTypeIsContainerLike(
  sourceProject: SourceProject,
  node: ts.Node,
): boolean {
  return typeIsContainerLike(
    sourceProject.checker.getTypeAtLocation(node),
    sourceProject,
  );
}

function typeIsContainerLike(
  type: ts.Type,
  sourceProject: SourceProject,
  seen = new Set<ts.Type>(),
): boolean {
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  if (
    type.symbol?.getName() === "IContainer" ||
    type.aliasSymbol?.getName() === "IContainer"
  ) {
    return true;
  }
  if (type.isUnionOrIntersection()) {
    return type.types.some((part) =>
      typeIsContainerLike(part, sourceProject, seen),
    );
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = sourceProject.checker.getBaseConstraintOfType(type);
    return constraint === undefined || constraint === type
      ? false
      : typeIsContainerLike(constraint, sourceProject, seen);
  }
  return false;
}

function expressionText(expression: ts.Expression): string {
  return unwrapExpression(expression).getText(expression.getSourceFile());
}
