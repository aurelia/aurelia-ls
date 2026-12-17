import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { readImportedExportName, readSourceImportBindings } from '../evaluation/import-bindings.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule, SemanticFrameworkSelection } from '../framework/versions.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { RuntimeHtmlShowResource } from '../resources/built-in-resources.js';
import { readBuiltInVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import {
  HydrateAttributeInstruction, InterpolationInstruction, PropertyBindingInstruction, TemplateBindingMode,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { typeSystemSourcePathIndex } from '../type-system/source-path-index.js';
import { ComputedObservationDependencyMode, ComputedObservationMemberKind } from './computed-observation.js';
import { AURELIA_COMPUTED_DECORATOR_MODULES, readComputedDecorator, readComputedDependency } from './computed-observation-recognition.js';
import { closedObservationOptions, hasObservationOwner, observationImport } from './rc-observation-authority.js';
import { RuntimeEffectKind, type RuntimeEffectProjectResult } from './runtime-effect.js';
import { expressionCreatesObservationRoot } from './runtime-effect-materializer.js';

const queueFunctions = new Set(['configureTaskQueue', 'getTaskQueueOptions']);
const apiNames = new Set(['computed', 'astTrack', 'IObservation', 'TaskQueueAggregateError', ...queueFunctions]);

type Site = Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end'>;

function observation(
  site: Site,
  selected: SemanticFrameworkRule,
  disabled: string,
  enabled: string,
  open?: string,
): SemanticFrameworkObservation {
  const unknown = selected.state === 'unknown' || open != null;
  return {
    ...site, rule: selected.id, state: unknown ? 'unknown' : 'known',
    value: unknown ? 'unknown' : selected.state,
    message: open ?? (selected.state === 'unknown' ? selected.explanation : selected.state === 'enabled' ? enabled : disabled),
  };
}

/** RuntimeEffect already admitted the resolution. A type annotation alone
 * also creates a possible effect, but cannot prove an installed receiver. */
function watchToken(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  typeSystem: TypeSystemProject,
  paths: ReadonlyMap<string, string>,
): ts.Expression | null {
  const method = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(method)) return null;
  let receiver = unwrapExpression(method.expression);
  if (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver)) {
    const name = ts.isIdentifier(receiver) ? receiver : receiver.name;
    const declarations = checker.getSymbolAtLocation(name)?.declarations;
    if (declarations?.length !== 1) return null;
    const decl = declarations[0]!;
    if ((!ts.isPropertyDeclaration(decl) && !ts.isVariableDeclaration(decl)) || decl.initializer == null) return null;
    receiver = unwrapExpression(decl.initializer);
  }
  return ts.isCallExpression(receiver) && expressionCreatesObservationRoot(receiver, typeSystem, paths)
    ? receiver.arguments[0] ?? null : null;
}

/** Static API/declaration changes, not claims that an app executes the calls.
 * Read only the participating project and its captured framework evidence. */
export function collectRcObservationSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
  effects: RuntimeEffectProjectResult,
  store: KernelStoreReadView,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const watches = new Map<string, Map<number, boolean | null>>();
  let paths: ReadonlyMap<string, string> | undefined;
  for (const effect of effects.readEffects()) {
    if (effect.effectKind !== RuntimeEffectKind.Watch) continue;
    const source = authoredSourceAddressForAnchorHandle(store, effect.sourceAddressHandle);
    if (source?.sourceFile == null || source.sourceSpan == null) continue;
    const file = canonicalTypeSystemPath(sourceFileAddressHostPath(project.workspaceRootDir, source.sourceFile));
    let calls = watches.get(file);
    if (calls == null) {
      calls = new Map();
      watches.set(file, calls);
    }
    calls.set(source.sourceSpan.start, effect.immediate);
  }
  for (const source of project.sourceFiles) {
    const file = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (file == null || file.isDeclarationFile) continue;
    const checker = typeSystem.forSourceFile(file.fileName).checker;
    const bindings = readSourceImportBindings(file, AURELIA_COMPUTED_DECORATOR_MODULES, apiNames, checker);
    if (bindings.locals.size === 0 && bindings.namespaces.size === 0) continue;
    const calls = watches.get(canonicalTypeSystemPath(file.fileName));
    const standard = !project.compilerOptions.optionsForFile(file.fileName).experimentalDecorators;
    const imports = new Map<ts.ImportDeclaration, boolean>();

    function record(
      node: ts.Node,
      api: ts.Expression,
      id: string,
      disabled: string,
      enabled: string,
      open?: string,
    ): void {
      const rule = framework.rules.find(r => r.id === id);
      const declaration = observationImport(api, checker);
      if (rule == null || declaration == null) return;
      if (id === 'queue-configuration' && (!ts.isStringLiteralLike(declaration.moduleSpecifier)
        || declaration.moduleSpecifier.text !== '@aurelia/runtime')) return;
      if (rule.basis !== 'explicit' && rule.state !== 'unknown' && open == null) {
        if (!imports.has(declaration)) imports.set(declaration, hasObservationOwner(declaration, framework));
        if (!imports.get(declaration)) open = 'Check the runtime package at this import before relying on its behavior.';
      }
      const loc = { filePath: path.resolve(project.rootDir, node.getSourceFile().fileName), start: node.getStart(), end: node.end };
      rows.push(observation(loc, rule, disabled, enabled, open));
    }

    function decoratorSite(member: ts.MethodDeclaration | ts.GetAccessorDeclaration, decorator: ts.Decorator): void {
      const value = unwrapExpression(decorator.expression);
      const api = ts.isCallExpression(value) ? value.expression : value;
      const computed = readComputedDecorator(decorator, bindings);
      if (ts.isMethodDeclaration(member)) {
        const name = computed != null ? 'computed' : readImportedExportName(api, bindings, apiNames);
        if (name !== 'computed' && name !== 'astTrack') return;
        record(decorator, api, 'computed-method',
          name === 'astTrack' ? 'The runtime does not export astTrack.'
            : computed?.call != null ? 'AUR0228: @computed(...) rejects methods; it expects a getter.'
              : 'Bare @computed is not a method decorator on this release.',
          '@' + name + ' supports methods called in an observation context. Ordinary calls do not start observation.');
        return;
      }
      const options = computed?.call?.arguments[0];
      if (computed == null || options == null) return;
      const object = unwrapExpression(options);
      if (!ts.isObjectLiteralExpression(object)) return;
      const dependency = readComputedDependency(computed, ComputedObservationMemberKind.Getter);
      const open = closedObservationOptions(object) ? undefined : 'Check the effective computed options, including overrides.';
      if (dependency.dependencyMode === ComputedObservationDependencyMode.Disabled) {
        record(decorator, api, 'computed-empty-deps',
          'An observed getter with deps: [] can still track reads automatically.',
          'An empty dependency list disables automatic tracking of getter reads.', open);
      } else if (dependency.deep && dependency.dependencyMode === ComputedObservationDependencyMode.ExplicitPropertyKeys) {
        record(decorator, api, 'computed-deep-cycle',
          'Deep observation can overflow the stack on a cyclic dependency graph.',
          'Deep observation visits each object once per traversal, including cycles. This site may still receive acyclic data.', open);
      }
    }

    function visit(node: ts.Node): void {
      if (standard && (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) && node.body != null) {
        for (const decorator of ts.getDecorators(node) ?? []) decoratorSite(node, decorator);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const api = readImportedExportName(node.expression, bindings, apiNames);
        if (api != null && (ts.isCallExpression(node) ? queueFunctions.has(api) : api === 'TaskQueueAggregateError')) {
          record(node.expression, node.expression, 'queue-configuration',
            '@aurelia/runtime does not export ' + api + '.', '@aurelia/runtime exports ' + api + '.');
        }
        if (ts.isCallExpression(node) && calls?.has(node.getStart()) && node.arguments.length >= 4) {
          const token = watchToken(node, checker, typeSystem, paths ??= typeSystemSourcePathIndex(project, typeSystem));
          if (token != null && readImportedExportName(token, bindings, apiNames) === 'IObservation') {
            const immediate = calls.get(node.getStart());
            const closed = closedObservationOptions(unwrapExpression(node.arguments[3]!)) && immediate != null;
            if (!closed || !immediate) record(node, token, 'observation-watch-immediate',
              'With immediate: false the framework watch does not subscribe until run() is called.',
              'With immediate: false the framework watch subscribes at creation but skips the initial callback.',
              closed ? undefined : 'Check whether this watch sets immediate: false at runtime.');
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

/** A bound built-in Show or Hide, not a local namesake or static attribute.
 * Only the queued-update guard is known. Teardown timing is a runtime input. */
export function collectRcShowSites(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(r => r.id === 'show-detach-guard');
  if (rule == null) return [];
  const rows: SemanticFrameworkObservation[] = [];
  for (const instruction of resourceLocalTemplateInstructions(resource)) {
    if (!(instruction instanceof HydrateAttributeInstruction)
      || !(readBuiltInVisibleTemplateResource(store, instruction.resource) instanceof RuntimeHtmlShowResource)) continue;
    const dynamic = instruction.bindingInstructionProductHandles.some(handle => {
      const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
      if (binding instanceof InterpolationInstruction) return binding.target === 'value';
      return binding instanceof PropertyBindingInstruction && binding.targetProperty === 'value'
        && (binding.bindingMode === TemplateBindingMode.ToView || binding.bindingMode === TemplateBindingMode.TwoWay);
    });
    if (!dynamic) continue;
    const source = authoredSourceAddressForAnchorHandle(store, instruction.sourceAddressHandle);
    if (source?.sourceFile == null || source.sourceSpan == null) continue;
    const { start, end } = source.sourceSpan;
    rows.push(observation({ filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end }, rule,
      'A queued visibility update can still write display after detaching starts.',
      'An inactive Show or Hide skips a queued visibility update after detaching.'));
  }
  return rows;
}
