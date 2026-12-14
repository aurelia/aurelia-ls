import type { ProjectBootFrame, SourceFileAdmission } from '../boot/frames.js';
import { aureliaProjectEvaluationOptions } from '../configuration/aurelia-project-evaluation.js';
import { EvaluationCompletionKind } from '../evaluation/completion.js';
import { StaticModuleGraphEvaluator } from '../evaluation/module-evaluator.js';
import { EvaluationExportKind } from '../evaluation/module-graph.js';
import { buildEvaluationModuleGraph, FileSystemEvaluationModuleSourceHost } from '../evaluation/module-host.js';
import { ResolvedEvaluationModuleSourceScope } from '../evaluation/package-origin.js';
import { linkedSourceAdmission, StaticProjectEvaluationSourceResult } from '../evaluation/project-evaluation.js';
import { EvaluationValueKind } from '../evaluation/values.js';
import type { KernelStore } from '../kernel/store.js';
import { packageNameForBareModuleSpecifier } from '../project-analysis/package-topology.js';
import { evaluatedRegistryRegisterFunction } from '../registration/evaluated-registration-value.js';
import type { HtmlModuleDependency } from './resource-reference.js';

type ExportTargets = HtmlModuleDependency['exportTargets'];

/** The convention preprocessor emits an ES namespace import from the HTML
 * module. Locate that exact runtime source through the app resolver without
 * adding a TS root or interpreting a resource dependency as an app bootstrap.
 * The pre-template publication observes all resolver reads, including misses. */
export class HtmlPackageImports {
  private readonly options = aureliaProjectEvaluationOptions();
  private host: FileSystemEvaluationModuleSourceHost | undefined;
  private readonly exports = new Map<string, ExportTargets>();
  readonly sources = new Map<string, StaticProjectEvaluationSourceResult>();

  constructor(
    private readonly store: KernelStore,
    private readonly project: ProjectBootFrame,
  ) {}

  resolve(template: SourceFileAdmission, specifier: string): ExportTargets {
    // Neither relative assets, loaders, nor aliases supplied by an unknown
    // bundler can establish a package namespace.
    const name = packageNameForBareModuleSpecifier(specifier);
    if (!name || /[?#:\\!]|\.[^/]+$/u.test(specifier)) return [];
    const project = this.project;
    const host = this.host ??= new FileSystemEvaluationModuleSourceHost(
      project.rootDir, project.inputGeneration.host, project.compilerOptions.options,
      this.options.moduleResolutionPolicy, project.authoredSources,
      fileName => project.compilerOptions.optionsForFile(fileName),
    );
    const key = host.resolveRuntimePackageSource(template.path, specifier);
    if (key == null) return [];
    const origin = host.readPackageOrigin(key);
    if (origin?.sourceScope !== ResolvedEvaluationModuleSourceScope.ExternalDependency
      || origin.packageInstance.name !== name) return [];
    const existing = this.exports.get(key);
    if (existing) return existing;
    const targets = this.readExports(host, key);
    this.exports.set(key, targets);
    return targets;
  }

  private readExports(host: FileSystemEvaluationModuleSourceHost, key: string): ExportTargets {
    const origin = host.readPackageOrigin(key)!;
    const { graph, unresolvedModules } = buildEvaluationModuleGraph(key, host);
    const record = graph.readModule(key);
    // A module-level register() takes precedence over recursive registration.
    // Keep barrels, non-local exports and open dependencies out of this proof.
    if (!record || unresolvedModules.length || record.exports.some(entry =>
      entry.exportName === 'register' || (entry.exportKind !== EvaluationExportKind.Local
        && entry.exportKind !== EvaluationExportKind.Default))) return [];
    const evaluator = new StaticModuleGraphEvaluator(
      graph, this.options.policy, this.options.runtimeHost, this.options.externalValueResolver,
    );
    const evaluated = evaluator.evaluateModule(key);
    if (evaluated?.completion.kind !== EvaluationCompletionKind.Normal) return [];
    const targets = record.exports.map(entry => entry.exportName).sort().flatMap(name => {
      const value = evaluator.readExportValue(key, name);
      if (value?.kind !== EvaluationValueKind.Class || value.declaration.getSourceFile() !== record.sourceFile
        || !value.declaration.name || evaluatedRegistryRegisterFunction(value)) return [];
      return [{ moduleKey: key, localName: value.declaration.name.text }];
    });
    if (targets.length) {
      this.sources.set(key, new StaticProjectEvaluationSourceResult(
        linkedSourceAdmission(this.store, this.project, record.sourceFile, origin),
        key, record.sourceFile, evaluated, [], [], origin,
      ));
    }
    return targets;
  }
}
