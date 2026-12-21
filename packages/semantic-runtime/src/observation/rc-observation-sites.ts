import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { readImportedExportName, readSourceImportBindings } from '../evaluation/import-bindings.js';
import { ResolvedEvaluationModuleSourceScope } from '../evaluation/package-origin.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { serviceProviderContradicted, sharesCompilerRuntime } from '../framework/service-provider.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';
import { hasNestedIndexWitness } from '../framework/release-rules.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { SourceFileRole } from '../kernel/address.js';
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
import {
  AURELIA_COMPUTED_DECORATOR_MODULES, configuredGetterSelector, observationDecorators, readComputedDependency, type ComputedDecoratorRead,
} from './computed-observation-recognition.js';
import { collectBatchOpenings, type NestedBatchWrites } from './nested-index-batch.js';
import { closedObservationOptions, hasObservationOwner, observationImport } from './rc-observation-authority.js';
import { observeRule, type ObservationSite } from './release-observation.js';
import { watchCountReads } from './rc-watch-counts.js';
import { RuntimeEffectKind, type RuntimeEffect, type RuntimeEffectProjectResult } from './runtime-effect.js';
import { expressionCreatesObservationRoot } from './runtime-effect-materializer.js';
import { startedStopSites } from './started-stop-sites.js';

const queueFunctions = new Set(['configureTaskQueue', 'getTaskQueueOptions']);
const apiNames = new Set(['computed', 'astTrack', 'batch', 'IObservation', 'TaskQueueAggregateError', ...queueFunctions]);

/** RuntimeEffect already admitted the resolution. A type annotation alone
 * also creates a possible effect, but cannot prove an installed receiver. */
function watchToken(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  typeSystem: TypeSystemProject,
  paths: ReadonlyMap<string, string>,
): { token: ts.Expression; resolver: ts.Expression; stable: boolean } | null {
  const method = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(method)) return null;
  let receiver = unwrapExpression(method.expression);
  let stable = true;
  if (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver)) {
    const name = ts.isIdentifier(receiver) ? receiver : receiver.name;
    const declarations = checkerLocalSymbol(checker, name)?.declarations;
    if (declarations?.length !== 1) return null;
    const decl = declarations[0]!;
    if ((!ts.isPropertyDeclaration(decl) && !ts.isVariableDeclaration(decl)) || decl.initializer == null) return null;
    stable = ts.isVariableDeclaration(decl)
      ? (decl.parent.flags & ts.NodeFlags.Const) !== 0
      : (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly) !== 0;
    receiver = unwrapExpression(decl.initializer);
  }
  return ts.isCallExpression(receiver) && expressionCreatesObservationRoot(receiver, typeSystem, paths)
    ? { token: receiver.arguments[0]!, resolver: receiver.expression, stable } : null;
}

type BatchState = SemanticFrameworkObservation['state'];

/** Inheriting the whole descriptor preserves a pair. A new getter doesn't
 * inherit the setter hidden behind it, even when both names are identical. */
function pairedSetter(getter: ts.GetAccessorDeclaration, checker: ts.TypeChecker): ts.SetAccessorDeclaration | undefined {
  if ((!ts.isIdentifier(getter.name) && !ts.isStringLiteralLike(getter.name))
    || (ts.getCombinedModifierFlags(getter) & ts.ModifierFlags.Static)) return;
  const declarations = checkerLocalSymbol(checker, getter.name)?.declarations;
  if (declarations?.length !== 2 || !declarations.includes(getter)) return;
  const setter = declarations.find(ts.isSetAccessorDeclaration);
  if (setter?.body && setter.parent === getter.parent) return setter;
}

// A linked template and its controller can be compiled by the consumer
// without making either an authored source of that app. Only admit the
// dependency's batch witness, and only from the same evaluated JS/TS source.
function* observationSources(project: ProjectBootFrame, typeSystem: TypeSystemProject, evaluation: StaticProjectEvaluationResult) {
  for (const source of project.sourceFiles) {
    const file = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (file && !file.isDeclarationFile) yield { file, linked: false };
  }
  for (const { sourceFile, packageOrigin } of evaluation.readEvaluatedSources()) {
    if (packageOrigin?.sourceScope !== ResolvedEvaluationModuleSourceScope.ExternalDependency
      || packageOrigin.buildLinks.length) continue; // A declaration-to-source bridge isn't the runtime module.
    const root = packageOrigin.packageInstance.physicalRootDir;
    const fileName = path.resolve(root, packageOrigin.packageRelativePath);
    if (project.sourceOwnership.admissionForHostPath(fileName)
      || project.workspacePackageSource(root, fileName)?.role !== SourceFileRole.AppSource) continue;
    const file = typeSystem.readProgramSourceFileByHostPath(fileName);
    if (file && !file.isDeclarationFile && file.text === sourceFile.text) yield { file, linked: true };
  }
}

/** Static API/declaration changes, not claims that an app executes the calls.
 * Read only the participating project and its captured framework evidence. */
export function collectRcObservationSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
  effects: RuntimeEffectProjectResult,
  store: KernelStoreReadView & ProductDetailReadView,
  evaluation: StaticProjectEvaluationResult,
): { rows: SemanticFrameworkObservation[]; nestedBatchWrites: NestedBatchWrites } {
  const rows: SemanticFrameworkObservation[] = [];
  const nestedBatchWrites = new Map<ts.Declaration, Map<ts.Declaration, BatchState>>();
  const witnessed = hasNestedIndexWitness(framework, project.projectConfiguration.frameworkProfile);
  const watches = new Map<string, Map<number, RuntimeEffect>>();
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
    calls.set(source.sourceSpan.start, effect);
  }
  for (const { file, linked } of observationSources(project, typeSystem, evaluation)) {
    const checker = typeSystem.forSourceFile(file.fileName).checker;
    if (!linked && file.text.includes('au-started')) {
      rows.push(...startedStopSites(project.rootDir, file, checker, framework, project.projectConfiguration.frameworkProfile));
    }
    const bindings = readSourceImportBindings(file, AURELIA_COMPUTED_DECORATOR_MODULES, apiNames, checker);
    if (bindings.locals.size === 0 && bindings.namespaces.size === 0) continue;
    const calls = watches.get(canonicalTypeSystemPath(file.fileName));
    const standard = !linked && !project.compilerOptions.optionsForFile(file.fileName).experimentalDecorators;
    const imports = new Map<ts.ImportDeclaration, boolean>();
    const batches = new Map<ts.ArrowFunction, BatchState>();

    function record(
      node: ts.Node,
      api: ts.Expression,
      id: string,
      disabled: string,
      enabled: string,
      open?: string,
      site: Pick<ObservationSite, 'start' | 'end'> = { start: node.getStart(), end: node.end },
      value?: string,
    ): BatchState | undefined {
      const rule = framework.rules.find(r => r.id === id);
      const declaration = observationImport(api, checker);
      if (rule == null || declaration == null) return;
      if (linked) {
        // The API call still belongs to the package's own report. The
        // consumer can use it only to qualify a real template read.
        if (!imports.has(declaration)) {
          imports.set(declaration, sharesCompilerRuntime(declaration, framework, project.projectConfiguration.frameworkProfile));
        }
        return rule.state !== 'unknown' && imports.get(declaration) ? 'known' : 'unknown';
      }
      if (id === 'queue-configuration' && (!ts.isStringLiteralLike(declaration.moduleSpecifier)
        || declaration.moduleSpecifier.text !== '@aurelia/runtime')) return;
      if (rule.basis !== 'explicit' && rule.state !== 'unknown' && open == null) {
        if (!imports.has(declaration)) imports.set(declaration, hasObservationOwner(declaration, framework));
        if (!imports.get(declaration)) open = 'Check the runtime package at this import before relying on its behavior.';
      }
      const loc = { filePath: path.resolve(project.rootDir, node.getSourceFile().fileName), start: site.start, end: site.end };
      const row = observeRule(loc, rule, disabled, enabled, open);
      rows.push(value != null && row.state === 'known' ? { ...row, value } : row);
      return row.state;
    }

    function decoratorSite(
      member: ts.MethodDeclaration | ts.GetAccessorDeclaration,
      decorator: ts.Decorator,
      computed: ComputedDecoratorRead | null,
      unverified: boolean,
    ): void {
      const value = unwrapExpression(decorator.expression);
      const api = ts.isCallExpression(value) ? value.expression : value;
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
      if (computed?.call == null) return;
      const options = computed.call.arguments[0];
      const object = options == null ? null : unwrapExpression(options);
      if (object && !ts.isObjectLiteralExpression(object)) return;
      const dependency = readComputedDependency(computed, ComputedObservationMemberKind.Getter);
      const open = unverified ? 'Verify the decorators and runtime imports on this getter before relying on its dependency list.'
        : !object || closedObservationOptions(object) ? undefined : 'Check the effective computed options, including overrides.';
      const setter = !object || dependency.dependencyMode === ComputedObservationDependencyMode.ProxyAutoTrack
        ? pairedSetter(member, checker) : undefined;
      if (setter && computed.call.arguments.length <= 1) {
        // The setter rule describes automatic tracking. On every RC,
        // @computed() instead accepts a write but fails to track it.
        const stale = !object && framework.rules.find(r => r.id === 'computed-getter-options')?.state === 'disabled';
        const working = 'Automatic observation preserves the matching setter and tracks reads through this getter.';
        const missing = 'After observation begins, writing this property can fail with AUR0221 even though it has a setter.';
        const staleRead = 'The setter can run, but an observed @computed() value can stay stale after the edit.';
        record(member.name, api, 'computed-setter-lookup',
          stale ? staleRead : missing, stale ? staleRead : working,
          ts.getDecorators(setter)?.length ? 'Check whether the setter decorator changes how writes work.' : open,
          undefined, stale ? 'stale-read' : undefined);
      }
      if (options == null) {
        record(decorator, api, 'computed-getter-options',
          'An observed @computed() getter can ignore subsequent changes to properties it reads.',
          'An observed @computed() getter automatically tracks its reads. This is not deps: [].', open);
        return;
      }
      if (configuredGetterSelector(computed, dependency)) {
        record(decorator, api, 'computed-getter-options',
          'A selector passed in the deps option can fail when observation starts. The shorthand selector is a different case.',
          'The deps option accepts a selector and tracks the properties it reads.', open);
      }
      if (dependency.dependencyMode === ComputedObservationDependencyMode.Disabled) {
        record(decorator, api, 'computed-empty-deps',
          'An observed getter with deps: [] can still track reads automatically.',
          'An empty dependency list disables automatic tracking of getter reads.', open);
      } else if (dependency.deep && dependency.dependencyMode === ComputedObservationDependencyMode.ExplicitPropertyKeys) {
        record(decorator, api, 'computed-deep-cycle',
          'Deep observation can overflow the stack on a cyclic dependency graph.',
          'Deep observation visits each object once per traversal, including cycles. This site may still receive acyclic data.', open);
        record(decorator, api, 'computed-nullable-deep',
          'If the deep dependency is null or undefined, observation can fail with AUR0199.',
          'A missing deep dependency stays subscribed for replacement. Its descendants are observed once the model exists.', open);
      }
    }

    function watchSite(node: ts.CallExpression, effect: RuntimeEffect): void {
      const request = watchToken(node, checker, typeSystem, paths ??= typeSystemSourcePathIndex(project, typeSystem));
      if (request == null || readImportedExportName(request.token, bindings, apiNames) !== 'IObservation') return;
      const options = node.arguments[3];
      const closed = options == null || (closedObservationOptions(unwrapExpression(options)) && effect.immediate != null);
      const redirected = framework.rules.find(rule => rule.id === 'observation-watch-immediate')?.basis !== 'explicit'
        && serviceProviderContradicted(request.resolver, checker, framework, '@aurelia/kernel');
      const mutable = redirected ? 'Check the resolver import. It may not resolve the expected observation service.'
        : request.stable ? undefined : 'This mutable field or variable was initialized with IObservation. Check whether it still holds that service at the call.';
      if (!closed || !effect.immediate) record(node, request.token, 'observation-watch-immediate',
        'With immediate: false the framework watch does not subscribe until run() is called.',
        'With immediate: false the framework watch subscribes at creation but skips the initial callback.',
        closed ? mutable : 'Check whether this watch sets immediate: false at runtime.');
      for (const read of watchCountReads(store, effect, node)) {
        record(node, request.token, 'collection-count-resubscribe',
          'The ' + read.label + ' observer uses the current count when the last subscriber returns.',
          'The ' + read.label + ' observer detaches with its last subscriber. After a mutation while detached, '
            + 'a new watch can miss the first change back to the old count.',
          mutable, read);
      }
    }

    function visit(node: ts.Node): void {
      if (standard && (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) && node.body != null) {
        for (const { decorator, computed, unverified } of observationDecorators(node, bindings, checker, framework)) {
          decoratorSite(node, decorator, computed, unverified);
        }
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const api = readImportedExportName(node.expression, bindings, apiNames);
        if (api === 'batch' && ts.isCallExpression(node) && node.arguments.length === 1) {
          const state = record(node.expression, node.expression, 'batch-notifications',
            'Batched edits can affect later updates. After deleting a repeated item, a later append can fail with AUR0814.',
            'A batch closes its change records before subsequent updates. An inner batch may still deliver before the outer batch ends.');
          const callback = unwrapExpression(node.arguments[0]!);
          if (state && ts.isArrowFunction(callback) && !callback.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) {
            const enclosing = ts.findAncestor(node, ts.isFunctionLike);
            if (enclosing && ts.isArrowFunction(enclosing)) {
              const outer = batches.get(enclosing);
              if (outer) collectBatchOpenings(node, callback, enclosing, checker, nestedBatchWrites,
                witnessed && state === 'known' && outer === 'known' ? 'known' : 'unknown');
            }
            batches.set(callback, state);
          }
        }
        if (!linked && api != null && (ts.isCallExpression(node) ? queueFunctions.has(api) : api === 'TaskQueueAggregateError')) {
          record(node.expression, node.expression, 'queue-configuration',
            '@aurelia/runtime does not export ' + api + '.', '@aurelia/runtime exports ' + api + '.');
        }
        if (!linked && ts.isCallExpression(node) && calls != null && node.arguments.length >= 3) {
          const effect = calls.get(node.getStart());
          if (effect != null) watchSite(node, effect);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return { rows, nestedBatchWrites };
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
    rows.push(observeRule({ filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end }, rule,
      'A queued visibility update can still write display after detaching starts.',
      'An inactive Show or Hide skips a queued visibility update after detaching.'));
  }
  return rows;
}
