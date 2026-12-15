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
import { evaluatedRegistryRegisterFunction, registrationKeyPressure } from '../registration/evaluated-registration-value.js';
import type { HtmlModuleDependency } from './resource-reference.js';

export interface HtmlPackageExports {
  readonly targets: HtmlModuleDependency['exportTargets'];
  readonly closedSourcePath?: string;
}

const noExports: HtmlPackageExports = { targets: [] };

/** The convention preprocessor emits an ES namespace import from the HTML
 * module. Locate that exact runtime source through the app resolver without
 * adding a TS root or interpreting a resource dependency as an app bootstrap.
 * The pre-template publication observes all resolver reads, including misses. */
export class HtmlPackageImports {
  private readonly options = aureliaProjectEvaluationOptions();
  private host: FileSystemEvaluationModuleSourceHost | undefined;
  private readonly exports = new Map<string, HtmlPackageExports>();
  readonly sources = new Map<string, StaticProjectEvaluationSourceResult>();

  constructor(
    private readonly store: KernelStore,
    private readonly project: ProjectBootFrame,
  ) {}

  resolve(template: SourceFileAdmission, specifier: string, aliased: boolean): HtmlPackageExports {
    // Neither relative assets, loaders, nor aliases supplied by an unknown
    // bundler can establish a package namespace.
    const name = packageNameForBareModuleSpecifier(specifier);
    if (!name || /[?#:\\!]|\.[^/]+$/u.test(specifier)) return noExports;
    const project = this.project;
    const host = this.host ??= new FileSystemEvaluationModuleSourceHost(
      project.rootDir, project.inputGeneration.host, project.compilerOptions.options,
      this.options.moduleResolutionPolicy, project.authoredSources,
      fileName => project.compilerOptions.optionsForFile(fileName),
    );
    const key = host.resolveRuntimePackageSource(template.path, specifier);
    if (key == null) return noExports;
    const origin = host.readPackageOrigin(key);
    if (origin?.sourceScope !== ResolvedEvaluationModuleSourceScope.ExternalDependency
      || origin.packageInstance.name !== name) return noExports;
    const cacheKey = aliased ? `aliased:${key}` : key;
    const existing = this.exports.get(cacheKey);
    if (existing) return existing;
    const targets = this.readExports(host, key, aliased);
    this.exports.set(cacheKey, targets);
    return targets;
  }

  private readExports(host: FileSystemEvaluationModuleSourceHost, key: string, aliased: boolean): HtmlPackageExports {
    const origin = host.readPackageOrigin(key)!;
    const { graph, unresolvedModules } = buildEvaluationModuleGraph(key, host);
    const record = graph.readModule(key);
    // Unaliased imports offer the namespace to the container. In contrast
    // aliasedResourcesRegistry enumerates *items*, bypassing module.register.
    if (!record || unresolvedModules.length || record.exports.some(entry =>
      (!aliased && entry.exportName === 'register') || (entry.exportKind !== EvaluationExportKind.Local
        && entry.exportKind !== EvaluationExportKind.Default))) return noExports;
    const evaluator = new StaticModuleGraphEvaluator(
      graph, this.options.policy, this.options.runtimeHost, this.options.externalValueResolver,
    );
    const evaluated = evaluator.evaluateModule(key);
    if (evaluated?.completion.kind !== EvaluationCompletionKind.Normal) return noExports;
    const targets = record.exports.map(entry => entry.exportName).sort().flatMap(name => {
      const value = evaluator.readExportValue(key, name);
      if (value?.kind !== EvaluationValueKind.Class || value.declaration.getSourceFile() !== record.sourceFile
        || !value.declaration.name || registrationKeyPressure(value).length) return [];
      const metadataOnly = evaluatedRegistryRegisterFunction(value) != null;
      if (metadataOnly && !aliased) return [];
      return [{ moduleKey: key, localName: value.declaration.name.text, metadataOnly }];
    });
    if (targets.length) {
      this.sources.set(key, new StaticProjectEvaluationSourceResult(
        linkedSourceAdmission(this.store, this.project, record.sourceFile, origin),
        key, record.sourceFile, evaluated, [], [], origin,
      ));
    }
    // A partial inventory is still useful to the editor, but cannot prove
    // that the whole namespace is safe to carry into a compiled definition.
    return !aliased && targets.length > 0 && targets.length === record.exports.length
      ? { targets, closedSourcePath: key }
      : { targets };
  }
}
