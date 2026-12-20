import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  createSemanticRuntime,
  isExactRuntimeTemplatePath,
  FrameworkCapabilityConfigurationState,
  FrameworkDiEffectCoverageState,
  NodeSemanticRuntimeProjectInputHost,
  matchesSemanticProjectInput,
  SemanticRuntimeProjectInputReadKind,
  type SemanticRuntimeProjectInputReadDescriptor,
  type SemanticApp,
  type SemanticAppNominatedEntry,
  type ResourceConventionTransformAdmissionInput,
  type OpenSemanticAppOptions,
} from '@aurelia-ls/semantic-runtime';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  materializeSemanticAppStandardConfigurationSourceAttachments,
  collectRetainedCompilerRegistrationPressure,
  semanticAppNeedsRuntimeCompositionAnalysis,
  CustomElementTemplateModuleRole,
  ResourceCarrierKind,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
  StandardConfigurationSourceCarrierKind,
  TemplateCompilerCompiledHandoffState,
  TemplateCompilerFrameworkInstructionType,
  type RuntimeRegistrationRequirementSelection,
  type RuntimeRegistrationRequirementReason,
  type SemanticAppRuntimeRegistrationRequirements,
  type SemanticAppTemplateCompilerHandoffResource,
  type StandardConfigurationSourceAttachment,
  type TemplateCompilerCompiledHandoffInstructionValue,
  type TemplateCompilerCompiledHandoffValue,
} from '@aurelia-ls/semantic-runtime/browser-template';
import {
  AotCompilerPatchModuleEmitter,
  type AotCompilerPatchModuleArtifact,
} from './compiler-patch-module-emitter.js';
import {
  AOT_COMPILER_PATCH_RUNTIME_MODULE_ID,
  AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE,
} from './compiler-patch-runtime-module.js';
import {
  AotFrameworkLinkEmitter,
  type AotFrameworkLinksOptions,
  type AotFrameworkLinkSessionAdmission,
  type AotPrepareFrameworkLinksRequest,
  type AotPrepareFrameworkLinksResult,
} from './framework-link.js';
import {
  AotSourceTransformEmitter,
  AotSourceTransformError,
  resourceImportBindingsMatch,
  type AotSourceTransformArtifact,
  type AotSourceTransformBrowserFacadePlan,
  type AotSourceTransformConfigurationPlan,
  type AotSourceTransformResourcePlan,
} from './source-transform.js';
import { assertTemplateValueUse } from './template-value-uses.js';
import {
  emitRuntimeConfiguration,
  AotRuntimeConfigurationPlan,
  type AotRuntimeConfigurationModuleArtifact,
  type AotRuntimeExpressionEntry,
  type AotRuntimeRegistrationPlan,
  type AotRuntimeRegistrationReference,
  type AotRuntimeRegistrationSelection,
} from './runtime-configuration.js';
import {
  AotArtifactError,
  AotTemplateModuleEmitter,
  createAotRawSourceMap,
  digestAotArtifact,
  emitAotJavaScriptValue,
  type AotRawSourceMap,
  type AotTemplateModuleArtifact,
} from './template-module-emitter.js';
import { visitCompiledHandoffInstructions } from './compiled-instructions.js';
import {
  applicationFallbackAdvisory,
  diagnosticSite,
  frameworkRejection,
  templateJitAdvisory,
  unavailableHandoffError,
  type DiagnosticInputs,
} from './compilation-diagnostics.js';
import { planTemplateAssets, type AotTemplateAssetResolver, type TemplateAssetPlan } from './template-assets.js';
import { hotTemplate, type AotHotTemplate } from './hot-template.js';

export const AOT_COMPILER_PATCH_PAYLOAD_MODULE_PREFIX = 'virtual:aurelia-aot/payload/';

export type SemanticAotRuntimeConfigurationMode =
  | 'preserve'
  | 'replace-explicit'
  | 'require-replaceable';

export type SemanticAotCompilationMode = 'strict' | 'compatible' | 'hybrid';

export interface SemanticAotBuildRequest {
  /** Dedicated build outputs below the root, not authored project trees. */
  readonly outputDirectories?: readonly string[];
  /** Opt in to server-side hot text proofs; a development mode string alone is not a request. */
  readonly development?: boolean;
  /** Register inputs even when the build is refused before a session can be returned. */
  readonly onWatchFile?: (fileName: string) => void;
  readonly resolveTemplateAssets?: AotTemplateAssetResolver;
  /** Opt in only with a matched development compiler, parser and browser runtime. */
  readonly compilerTarget?: TemplateCompilerCompiledHandoffValue['compilerTarget'];
  readonly root: string;
  readonly mode: string;
  readonly environmentName: string;
  readonly sourcemap: boolean | 'inline' | 'hidden';
  /** Explicit dormant app factory activation; exported functions are never executed merely because they exist. */
  readonly nominatedEntry?: SemanticAppNominatedEntry | null;
  /** Omit to preserve every authored StandardConfiguration occurrence. */
  readonly runtimeConfiguration?: SemanticAotRuntimeConfigurationMode;
  /** Compatible builds preserve the application as JIT when unsupported hook effects cannot be confined. */
  readonly compilationMode?: SemanticAotCompilationMode;
  /** Hybrid only: exact external HTML files relative to root, never patterns or generated child views. */
  readonly runtimeTemplates?: readonly string[];
  /** Exact source reach declared by the active build conventions provider. */
  readonly conventionTransformAdmission?: ResourceConventionTransformAdmissionInput | null;
  /** Exact framework ESM inventory offered to the optional link preparation port. */
  readonly frameworkLinks?: AotFrameworkLinksOptions;
}

export interface SemanticAotTemplateRequest {
  readonly sourcePath: string;
}

export type SemanticAotTemplateDisposition = 'compiled' | 'runtime';

export interface SemanticAotCompilationEvidence {
  readonly mode: SemanticAotCompilationMode;
  readonly fallbackScope: 'none' | 'template' | 'application';
  readonly preserved: readonly {
    readonly resourceName: string;
    readonly address: SemanticAppTemplateCompilerHandoffResource['address'];
    readonly source: SemanticAppTemplateCompilerHandoffResource['source'];
    readonly reasons: SemanticAppTemplateCompilerHandoffResource['reasons'];
    readonly disposition: 'unsupported-hook' | 'application-fallback' | 'explicit-runtime';
  }[];
}

export interface SemanticAotBuildAdvisory {
  readonly code: 'AOT_APPLICATION_JIT_FALLBACK' | 'AOT_TEMPLATE_JIT_PRESERVED';
  readonly message: string;
  readonly sourcePath: string | null;
  /** The hook declaration can live in another source file than the affected template. */
  readonly loc?: { readonly file: string; readonly line: number; readonly column: number };
}

export interface SemanticAotTemplateArtifact {
  readonly hotTemplate?: AotHotTemplate;
  readonly sourcePath: string;
  readonly code: string;
  readonly map: AotRawSourceMap;
  readonly digest: string;
  /** Resource realized directly by this complete view-definition module. */
  readonly resource: SemanticAotTemplateResourceIdentity | null;
  readonly payload: SemanticAotTemplatePayloadReference | null;
}

export interface SemanticAotTemplateResourceIdentity {
  readonly carrierSourcePath: string;
  readonly resourceKey: string;
  readonly compilerVariantKey: string;
  readonly definitionName: string;
}

export interface SemanticAotTemplatePayloadReference {
  readonly carrierSourcePath: string;
  readonly resourceKey: string;
  readonly compilerVariantKey: string;
  readonly definitionName: string;
  readonly payloadSpecifier: string;
  readonly payloadDigest: string;
}

export interface SemanticAotSourceTransformRequest {
  readonly sourcePath: string;
  readonly code: string;
}

export type SemanticAotSourceTransformArtifact = AotSourceTransformArtifact;

export interface SemanticAotVirtualModuleRequest {
  readonly specifier: string;
}

export interface SemanticAotVirtualModuleArtifact {
  readonly hotTemplate?: AotHotTemplate;
  readonly specifier: string;
  readonly code: string;
  readonly map: AotRawSourceMap | null;
  readonly digest: string;
}

export interface SemanticAotArtifactEvidence {
  readonly generation: string;
  readonly analysisCount: number;
  readonly analysis: SemanticAotAnalysisEvidence;
  readonly compilation: SemanticAotCompilationEvidence;
  readonly artifacts: readonly {
    readonly sourcePath: string;
    readonly carrierSourcePath: string;
    readonly resourceKey: string;
    readonly compilerVariantKey: string;
    readonly payloadSpecifier: string | null;
    readonly definitionName: string;
    readonly needsCompile: false;
    readonly digest: string;
    readonly map: AotRawSourceMap;
    readonly bindingReads: AotTemplateModuleArtifact['bindingReads'];
  }[];
  readonly runtimeConfiguration: SemanticAotRuntimeConfigurationEvidence;
}

export interface SemanticAotAnalysisEvidence {
  readonly depth: 'runtime-topology' | 'binding-observation';
  readonly templateBreadth: 'app-aggregate';
}

export interface SemanticAotRuntimeConfigurationEvidence {
  readonly mode: SemanticAotRuntimeConfigurationMode;
  /** Static target demand only. Source receivers and programmatic callers can still require the real service. */
  readonly nodeObserverLocator: SemanticAppRuntimeRegistrationRequirements['nodeObserverLocator'];
  readonly occurrences: readonly SemanticAotRuntimeConfigurationOccurrenceEvidence[];
  readonly modules: readonly {
    readonly moduleSpecifier: string;
    readonly planDigest: string;
    readonly digest: string;
    readonly enableCoercion: boolean;
    readonly coerceNullish: boolean;
    readonly spreadLookup: boolean;
    readonly expressionCount: number;
    readonly registrations: AotRuntimeRegistrationPlan;
  }[];
}

export interface SemanticAotRuntimeConfigurationOccurrenceEvidence {
  readonly operationProductHandle: string;
  readonly operationOrdinal: number;
  readonly carrierKind: string;
  readonly coverageState: string;
  readonly openSummary: string | null;
  readonly nestedDiCoverageState: string;
  readonly nestedDiOpenSummary: string | null;
  readonly sourcePath: string | null;
  readonly start: number | null;
  readonly end: number | null;
  readonly disposition: 'preserved' | 'replaced' | 'non-replaceable';
  readonly moduleSpecifier: string | null;
  readonly reasonKind: string | null;
  readonly reason: string | null;
}

interface PendingResourceArtifact {
  readonly hotTemplate?: AotHotTemplate;
  readonly spreadLookup: boolean;
  readonly assets: TemplateAssetPlan | undefined;
  readonly projectRoot: string;
  readonly templateSourcePath: string;
  readonly sourceText: string;
  readonly carrierSourcePath: string;
  readonly resourceKey: string;
  readonly compilerVariantKey: string;
  readonly payloadSpecifier: string;
  readonly handoff: TemplateCompilerCompiledHandoffValue;
}

interface PendingRuntimeConfigurationReplacement {
  readonly sourcePath: string;
  readonly configuration: AotSourceTransformConfigurationPlan | null;
  readonly browserFacade: AotSourceTransformBrowserFacadePlan | null;
}

interface RuntimeConfigurationBuildPlan {
  readonly replacements: readonly PendingRuntimeConfigurationReplacement[];
  readonly artifacts: ReadonlyMap<string, AotRuntimeConfigurationModuleArtifact>;
  readonly evidence: SemanticAotRuntimeConfigurationEvidence;
}

export interface WatchedInput {
  readonly fileName: string;
  text?: string | undefined;
  exists?: boolean;
}

/** Project input reads own their paths and values. Do not retain their live generation or validation callbacks. */
function watchedInputs(project: SemanticApp['project'], reads = project.inputGeneration.readRegisteredInputs()): readonly WatchedInput[] {
  const authored = new Set(project.sourceFiles.map(source => canonicalPath(path.resolve(project.rootDir, source.path))));
  const configuration = new Set(project.compilerOptions.readRegisteredInputs().map(read => read.readKey));
  const files = new Map<string, WatchedInput>();
  for (const { descriptor, readKey, value } of reads) {
    if (descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileContent
      && descriptor.kind !== SemanticRuntimeProjectInputReadKind.FileExistence) continue;
    const fileName = descriptor.fileName;
    const key = canonicalPath(fileName);
    // Keep actual workspace dependencies (including shared declarations and extended configs), not
    // the checker's package search up to the filesystem root or every installed TypeScript library.
    if (!configuration.has(readKey)) {
      if (key.includes('/node_modules/')) continue;
      if (descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence) {
        // Discovery probes every directory entry. Only admitted files or negative lookups matter here.
        if (value === true ? !authored.has(key) : !project.authoredSources.contains(fileName)) continue;
      } else if (value == null && !project.authoredSources.contains(fileName)) continue;
    }
    const input = files.get(key) ?? { fileName };
    if (typeof value === 'boolean') input.exists = value;
    else if (typeof value === 'string' || value === undefined) input.text = value;
    files.set(key, input);
  }
  return [...files.values()].sort((a, b) => a.fileName.localeCompare(b.fileName));
}

interface PackageResolutionRead {
  readonly descriptor: Extract<SemanticRuntimeProjectInputReadDescriptor, { kind:
    SemanticRuntimeProjectInputReadKind.Realpath | SemanticRuntimeProjectInputReadKind.DirectoryExistence
    | SemanticRuntimeProjectInputReadKind.FileContent | SemanticRuntimeProjectInputReadKind.FileExistence }>;
  readonly observedRevision: string;
}

/** Recheck consumed package boundaries, not all of node_modules. In particular,
 * a new nested installation can supersede an entry without touching a watched
 * source or the previously selected manifest. Never watch whole directories. */
function packageResolutionInputs(
  reads: ReturnType<SemanticApp['project']['inputGeneration']['readRegisteredInputs']>,
  admittedSources?: ReadonlyMap<string, string>,
) {
  const inputs: PackageResolutionRead[] = [];
  const linkedSources: string[] = [];
  const resolved = createHash('sha256');
  for (const { descriptor, readKey, observedRevision, value } of reads) {
    switch (descriptor.kind) {
      case SemanticRuntimeProjectInputReadKind.Realpath:
        // The physical module remains valid when a package link is retargeted.
        // Keep the corresponding logical file as a second watch input, only
        // when this resolution actually supplied a selected compiler operand.
        if (typeof value === 'string' && admittedSources?.has(canonicalPath(value))
          && canonicalPath(descriptor.fileName) !== canonicalPath(value)
          && canonicalPath(descriptor.fileName).includes('/node_modules/')) {
          linkedSources.push(descriptor.fileName);
        }
        break;
      case SemanticRuntimeProjectInputReadKind.DirectoryExistence:
        if (value !== false || !canonicalPath(descriptor.directoryName).split('/').includes('node_modules')) continue;
        break;
      case SemanticRuntimeProjectInputReadKind.FileContent:
      case SemanticRuntimeProjectInputReadKind.FileExistence: {
        const file = canonicalPath(descriptor.fileName);
        if (!file.endsWith('/package.json') && !(descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence
          && file.includes('/node_modules/') && /\.[cm]?js$/u.test(file))) continue;
        break;
      }
      default:
        // A build can create its own cache and output entries.
        continue;
    }
    inputs.push({ descriptor, observedRevision });
    // Missing paths must invalidate a held session. Across two completed
    // resolutions, however, an absent node_modules and absent children under
    // a newly created Vite cache can denote the same package selection.
    if (value === true || typeof value === 'string') resolved.update(JSON.stringify([readKey, observedRevision]));
  }
  return { inputs, linkedSources, revision: resolved.digest('hex') };
}

/** One publication slot per invocation, never reused by a later or overlapping build. */
interface BuildPublication {
  session: SemanticAotBuildSession | null;
}

type CompilerResourceImport = ReturnType<typeof materializeSemanticAppTemplateCompilerHandoffs>['compilerResourceImports'][number];

export class SemanticAotBuildSession {
  readonly #resolution: ReturnType<typeof packageResolutionInputs>;
  readonly #inputs: readonly WatchedInput[];
  readonly #watchFiles: readonly string[];
  readonly #packageImports = new Map<string, CompilerResourceImport[]>();
  readonly #publication: BuildPublication;
  readonly #runtimeTemplates: readonly string[];
  readonly #runtimeTemplateKeys: ReadonlySet<string>;
  readonly #pendingByVariant: ReadonlyMap<string, PendingResourceArtifact>;
  readonly #pendingByPayloadSpecifier: ReadonlyMap<string, PendingResourceArtifact>;
  readonly #pendingByCarrierPath: ReadonlyMap<string, readonly PendingResourceArtifact[]>;
  readonly #pendingByTemplatePath: ReadonlyMap<string, readonly PendingResourceArtifact[]>;
  readonly #configurationByCarrierPath: ReadonlyMap<string, readonly PendingRuntimeConfigurationReplacement[]>;
  readonly #configurationArtifacts: ReadonlyMap<string, AotRuntimeConfigurationModuleArtifact>;
  readonly #runtimeConfigurationEvidence: SemanticAotRuntimeConfigurationEvidence;
  readonly #analysisEvidence: SemanticAotAnalysisEvidence;
  readonly #frameworkLinkAdmission: AotFrameworkLinkSessionAdmission;
  readonly #compilationEvidence: SemanticAotCompilationEvidence;
  readonly #templateArtifactsByVariant = new Map<string, AotTemplateModuleArtifact>();
  readonly #patchArtifactsByVariant = new Map<string, AotCompilerPatchModuleArtifact>();
  readonly #evidenceByVariant = new Map<string, SemanticAotArtifactEvidence['artifacts'][number]>();
  readonly #fullEmitter = new AotTemplateModuleEmitter();
  readonly #patchEmitter = new AotCompilerPatchModuleEmitter();
  readonly #sourceEmitter = new AotSourceTransformEmitter();
  readonly #frameworkLinkEmitter = new AotFrameworkLinkEmitter();

  public constructor(
    readonly generation: string,
    pending: readonly PendingResourceArtifact[],
    runtimeConfiguration: RuntimeConfigurationBuildPlan,
    analysisEvidence: SemanticAotAnalysisEvidence,
    private readonly admittedSources: ReadonlyMap<string, string>,
    frameworkLinkAdmission: AotFrameworkLinkSessionAdmission = {
      state: 'c0-fallback',
      reasonKind: 'framework-link-session-unadmitted',
      reason: 'This semantic AOT session has no admitted framework-link closure.',
    },
    compilation: SemanticAotCompilationEvidence = { mode: 'strict', fallbackScope: 'none', preserved: [] },
    private readonly analysisCount = 1,
    readonly advisories: readonly SemanticAotBuildAdvisory[] = [],
    inputs: readonly WatchedInput[] = [],
    publication: BuildPublication = { session: null },
    scriptImports: readonly CompilerResourceImport[] = [],
    resolution = packageResolutionInputs([]),
  ) {
    this.#resolution = resolution;
    this.#inputs = inputs;
    this.#watchFiles = Object.freeze([...inputs.map(input => input.fileName), ...resolution.linkedSources]);
    this.#publication = publication;
    if (compilation.fallbackScope === 'application'
      && (pending.length > 0 || runtimeConfiguration.replacements.length > 0 || runtimeConfiguration.artifacts.size > 0)) {
      throw new Error('Application-wide JIT fallback cannot retain compiler or configuration patches.');
    }
    this.#pendingByVariant = new Map(pending.map((artifact) => [artifact.compilerVariantKey, artifact]));
    const compilerPatchPending = pending.filter(requiresCarrierCompilerPatch);
    this.#pendingByPayloadSpecifier = new Map(
      compilerPatchPending.map((artifact) => [artifact.payloadSpecifier, artifact]),
    );
    if (
      this.#pendingByVariant.size !== pending.length
      || this.#pendingByPayloadSpecifier.size !== compilerPatchPending.length
    ) {
      throw new Error('AOT semantic build produced duplicate resource compiler variants.');
    }
    this.#pendingByCarrierPath = groupPendingByPath(
      compilerPatchPending,
      (artifact) => artifact.carrierSourcePath,
    );
    this.#pendingByTemplatePath = groupPendingByPath(pending, (artifact) => artifact.templateSourcePath);
    this.#configurationByCarrierPath = groupPendingByPath(
      runtimeConfiguration.replacements,
      (replacement) => replacement.sourcePath,
    );
    this.#configurationArtifacts = runtimeConfiguration.artifacts;
    this.#runtimeConfigurationEvidence = runtimeConfiguration.evidence;
    this.#analysisEvidence = analysisEvidence;
    this.#frameworkLinkAdmission = frameworkLinkAdmission;
    this.#compilationEvidence = compilation;
    this.#runtimeTemplates = Object.freeze(compilation.preserved.flatMap(resource =>
      resource.disposition === 'explicit-runtime' ? [resource.source!.path!] : [],
    ));
    this.#runtimeTemplateKeys = new Set(this.#runtimeTemplates.map(canonicalPath));
    if (compilation.fallbackScope !== 'application') {
      for (const edge of scriptImports) this.#addPackageImport(edge);
      for (const resource of pending) {
        for (const definition of resource.handoff.definitions) {
          for (const { htmlImport } of definition.header.dependencies) {
            if (htmlImport?.closedSourcePath == null) continue;
            this.#addPackageImport({
              importer: resource.templateSourcePath,
              specifier: htmlImport.specifier,
              sourcePath: path.resolve(resource.projectRoot, htmlImport.closedSourcePath),
            });
          }
        }
      }
    }
  }

  #addPackageImport(edge: CompilerResourceImport): void {
    const key = canonicalPath(edge.importer);
    const imports = this.#packageImports.get(key) ?? [];
    imports.push(Object.freeze({ ...edge }));
    this.#packageImports.set(key, imports);
  }

  /** Runtime edges whose resolution the delivery host must corroborate before publishing. */
  public packageImportsFor(request: SemanticAotTemplateRequest): {
    readonly imports: readonly CompilerResourceImport[];
    matchesScriptBindings(code: string): boolean;
  } | null {
    if (!this.#packageImports.size) return null;
    const key = canonicalPath(request.sourcePath);
    const imports = this.#packageImports.get(key);
    if (imports == null) return null;
    const source = this.admittedSources.get(key);
    const specifiers = new Set(imports.flatMap(edge => edge.specifier == null ? [] : [edge.specifier]));
    return {
      imports: Object.freeze(imports),
      matchesScriptBindings: (code: string) => source != null
        && resourceImportBindingsMatch(request.sourcePath, source, code, specifiers,
          imports.flatMap(edge => edge.localName == null ? [] : [edge.localName])),
    };
  }

  /** Absolute matched HTML paths. Whole-application fallback does not declare local islands. */
  public get runtimeTemplates(): readonly string[] {
    return this.#runtimeTemplates;
  }

  /** Absolute host paths, including missing files. For watcher registration, not browser delivery. */
  public get watchFiles(): readonly string[] {
    return this.#watchFiles;
  }

  /** Explicit build-boundary check, not an implicit live read during artifact consumption. */
  public isCurrent(): boolean {
    const host = new NodeSemanticRuntimeProjectInputHost();
    return this.#inputs.every(input => {
      if (input.exists === false) return !host.fileExists(input.fileName);
      if ('text' in input && host.readFile(input.fileName) !== input.text) return false;
      return input.text != null || input.exists == null || host.fileExists(input.fileName);
    }) && this.#resolution.inputs.every(input => matchesSemanticProjectInput(host, input));
  }

  /** One-shot publication checks selected compiler operands, not unrelated script values. */
  public staleCompilerInput(): string | undefined {
    const host = new NodeSemanticRuntimeProjectInputHost();
    for (const [file, text] of this.admittedSources) {
      if (host.readFile(file) !== text) return file;
    }
    const changed = this.#resolution.inputs.find(input => !matchesSemanticProjectInput(host, input))?.descriptor;
    if (changed == null) return undefined;
    return 'fileName' in changed ? changed.fileName : changed.directoryName;
  }

  /** Compare the captured, sorted inputs even after the earlier session closed.
   * Rereading disk cannot tell which changes the new generation consumed. */
  public sameInputsExceptTextOf(previous: unknown, request: SemanticAotTemplateRequest): boolean {
    if (!(previous instanceof SemanticAotBuildSession) || previous.#inputs.length !== this.#inputs.length
      || previous.#resolution.revision !== this.#resolution.revision) return false;
    const changed = canonicalPath(request.sourcePath);
    return this.#inputs.every((input, i) => {
      const old = previous.#inputs[i]!;
      return input.fileName === old.fileName && input.exists === old.exists
        && ('text' in input) === ('text' in old)
        && (input.text === old.text || (input.text != null && old.text != null && canonicalPath(input.fileName) === changed));
    });
  }

  /** Release the provider's evidence reference without revoking another session or an in-flight reader. */
  public close(): void {
    this.#publication.session = null;
  }

  /** Does not claim or mark an artifact consumed. An absent proof requires an ordinary reload. */
  public hotTemplateFor(request: SemanticAotTemplateRequest): AotHotTemplate | undefined {
    const candidates = this.#pendingByTemplatePath.get(canonicalPath(request.sourcePath));
    return candidates?.length === 1 ? candidates[0]!.hotTemplate : undefined;
  }

  /** Direct compiler inputs only. An imported helper can still affect an owner through the module graph. */
  public ownsSource(request: SemanticAotTemplateRequest): boolean {
    return this.admittedSources.has(canonicalPath(request.sourcePath));
  }

  public prepareFrameworkLinks(
    request: AotPrepareFrameworkLinksRequest,
  ): Promise<AotPrepareFrameworkLinksResult> {
    return this.#frameworkLinkEmitter.prepare(request, this.#frameworkLinkAdmission);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- The build port rejects on synchronous emitter errors.
  public async artifactFor(request: SemanticAotTemplateRequest): Promise<SemanticAotTemplateArtifact> {
    const key = canonicalPath(request.sourcePath);
    const candidates = this.#pendingByTemplatePath.get(key) ?? [];
    if (candidates.length !== 1) {
      throw new AotArtifactError(
        'AOT_ARTIFACT_INVALID_HANDOFF',
        candidates.length === 0
          ? `No exact semantic AOT handoff exists for '${request.sourcePath}'.`
          : `Template source '${request.sourcePath}' belongs to ${candidates.length} resource variants and cannot identify one standalone module.`,
        request.sourcePath,
      );
    }
    const pending = candidates[0]!;
    const templateModuleRole = pending.handoff.address.sourceAttachment?.templateModuleRole;
    const bridge = templateModuleRole === CustomElementTemplateModuleRole.TemplateValue;
    const completeDefinitionModule = templateModuleRole === CustomElementTemplateModuleRole.DefinitionModule;
    const compilerPayload = completeDefinitionModule ? null : this.#patchArtifactFor(pending);
    if (compilerPayload != null) {
      this.#recordEvidence(pending, compilerPayload, pending.payloadSpecifier);
    }
    let artifact = this.#templateArtifactsByVariant.get(pending.compilerVariantKey);
    if (artifact == null) {
      const emissionRequest = templateEmissionRequest(pending);
      if (bridge) {
        const code = `export { template, template as default } from ${JSON.stringify(pending.payloadSpecifier)};\n`;
        const map = createAotRawSourceMap(emissionRequest, '?aurelia-aot-template-bridge');
        artifact = {
          sourcePath: pending.templateSourcePath,
          definitionName: pending.handoff.resourceName,
          needsCompile: false,
          code,
          map,
          bindingReads: [],
          digest: digestAotArtifact(code, map),
        };
      } else {
        artifact = this.#fullEmitter.emit(emissionRequest);
      }
      this.#templateArtifactsByVariant.set(pending.compilerVariantKey, artifact);
    }
    if (completeDefinitionModule) {
      this.#recordEvidence(pending, artifact, null);
    }
    let payload: SemanticAotTemplatePayloadReference | null = null;
    if (bridge) {
      if (compilerPayload == null) {
        throw new Error('AOT template-value bridge unexpectedly has no compiler payload.');
      }
      payload = {
        carrierSourcePath: pending.carrierSourcePath,
        resourceKey: pending.resourceKey,
        compilerVariantKey: pending.compilerVariantKey,
        definitionName: pending.handoff.resourceName,
        payloadSpecifier: pending.payloadSpecifier,
        payloadDigest: compilerPayload.digest,
      };
    }
    return {
      sourcePath: request.sourcePath,
      ...(completeDefinitionModule && pending.hotTemplate != null ? { hotTemplate: pending.hotTemplate } : {}),
      code: artifact.code,
      map: copyRawSourceMap(artifact.map),
      digest: artifact.digest,
      resource: !completeDefinitionModule
        ? null
        : {
            carrierSourcePath: pending.carrierSourcePath,
            resourceKey: pending.resourceKey,
            compilerVariantKey: pending.compilerVariantKey,
            definitionName: pending.handoff.resourceName,
          },
      payload,
    };
  }

  /** Decide ownership before a bundler claims an AOT module; emission failures never imply fallback. */
  public templateDispositionFor(request: SemanticAotTemplateRequest): SemanticAotTemplateDisposition {
    // Unknown/dynamic template demand is ordinary JIT input once the entire application is preserved.
    if (this.#compilationEvidence.fallbackScope === 'application') return 'runtime';
    const key = canonicalPath(request.sourcePath);
    if (this.#runtimeTemplateKeys.has(key)) return 'runtime';
    if (this.#pendingByTemplatePath.has(key)) return 'compiled';
    throw new AotArtifactError(
      'AOT_ARTIFACT_INVALID_HANDOFF',
      `No semantic compilation disposition exists for '${request.sourcePath}'.`,
      request.sourcePath,
    );
  }

  /** Verify the original JIT input before the official loader spends a local runtime selection. */
  public runtimeTemplateSourceFor(request: SemanticAotTemplateRequest): string | undefined {
    const key = canonicalPath(request.sourcePath);
    return this.#runtimeTemplateKeys.has(key) ? this.admittedSources.get(key) : undefined;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- The build port rejects on synchronous source errors.
  public async transformSource(
    request: SemanticAotSourceTransformRequest,
  ): Promise<SemanticAotSourceTransformArtifact | null> {
    const key = canonicalPath(request.sourcePath);
    const admitted = this.admittedSources.get(key);
    // Validate before the no-patch return: selected resource scripts need not own a template or any edit.
    if (admitted != null && request.code !== admitted) {
      throw new AotSourceTransformError(
        'AOT_SOURCE_STALE',
        `Source '${request.sourcePath}' differs from the admitted AOT build input. Restart the build with the current source.`,
        request.sourcePath,
      );
    }
    const pending = this.#pendingByCarrierPath.get(key) ?? [];
    const runtimeReplacements = this.#configurationByCarrierPath.get(key) ?? [];
    if (pending.length === 0 && runtimeReplacements.length === 0) return null;
    const plans = pending.map((resource): AotSourceTransformResourcePlan => {
      const artifact = this.#patchArtifactFor(resource);
      const attachment = resource.handoff.address.sourceAttachment;
      if (attachment == null) {
        throw new AotArtifactError(
          'AOT_ARTIFACT_INVALID_HANDOFF',
          `AOT handoff '${resource.handoff.resourceName}' has no resource source attachment.`,
          request.sourcePath,
        );
      }
      const root = rootDefinition(resource.handoff);
      validateAotCarrierPatchHandoff(resource.handoff, request.sourcePath);
      return {
        resourceKey: resource.resourceKey,
        compilerVariantKey: resource.compilerVariantKey,
        definitionName: resource.handoff.resourceName,
        carrierKind: attachment.carrierKind,
        carrier: attachment.carrier,
        targetLocalName: root.header.target?.localName ?? null,
        targetDeclaration: attachment.targetDeclaration,
        payloadSpecifier: resource.payloadSpecifier,
        payloadDigest: artifact.digest,
      };
    });
    return this.#sourceEmitter.emit({
      sourcePath: request.sourcePath,
      code: request.code,
      resources: collapseEquivalentAotResourcePlans(request.sourcePath, plans),
      configurations: runtimeReplacements.flatMap((replacement) =>
        replacement.configuration == null ? [] : [replacement.configuration]
      ),
      browserFacades: runtimeReplacements.flatMap((replacement) =>
        replacement.browserFacade == null ? [] : [replacement.browserFacade]
      ),
      runtimeModuleSpecifier: AOT_COMPILER_PATCH_RUNTIME_MODULE_ID,
    });
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- The build port rejects on synchronous payload errors.
  public async virtualModuleFor(
    request: SemanticAotVirtualModuleRequest,
  ): Promise<SemanticAotVirtualModuleArtifact | null> {
    if (this.#compilationEvidence.fallbackScope === 'application') return null;
    if (request.specifier === AOT_COMPILER_PATCH_RUNTIME_MODULE_ID) {
      return {
        specifier: request.specifier,
        code: AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE,
        map: null,
        digest: `sha256:${createHash('sha256').update(AOT_COMPILER_PATCH_RUNTIME_MODULE_SOURCE).digest('hex')}`,
      };
    }
    const configuration = this.#configurationArtifacts.get(request.specifier);
    if (configuration != null) {
      return {
        specifier: configuration.moduleId,
        code: configuration.code,
        map: null,
        digest: configuration.digest,
      };
    }
    const pending = this.#pendingByPayloadSpecifier.get(request.specifier);
    if (pending == null) return null;
    const artifact = this.#patchArtifactFor(pending);
    this.#recordEvidence(pending, artifact, pending.payloadSpecifier);
    return {
      specifier: request.specifier,
      ...(pending.hotTemplate == null ? {} : { hotTemplate: pending.hotTemplate }),
      code: artifact.code,
      map: copyRawSourceMap(artifact.map),
      digest: artifact.digest,
    };
  }

  #patchArtifactFor(pending: PendingResourceArtifact): AotCompilerPatchModuleArtifact {
    let artifact = this.#patchArtifactsByVariant.get(pending.compilerVariantKey);
    if (artifact != null) return artifact;
    artifact = this.#patchEmitter.emit(templateEmissionRequest(pending));
    this.#patchArtifactsByVariant.set(pending.compilerVariantKey, artifact);
    return artifact;
  }

  #recordEvidence(
    pending: PendingResourceArtifact,
    artifact: Pick<AotTemplateModuleArtifact, 'sourcePath' | 'definitionName' | 'needsCompile' | 'digest' | 'map' | 'bindingReads'>,
    payloadSpecifier: string | null,
  ): void {
    this.#evidenceByVariant.set(pending.compilerVariantKey, {
      sourcePath: artifact.sourcePath,
      carrierSourcePath: pending.carrierSourcePath,
      resourceKey: pending.resourceKey,
      compilerVariantKey: pending.compilerVariantKey,
      payloadSpecifier,
      definitionName: artifact.definitionName,
      needsCompile: artifact.needsCompile,
      digest: artifact.digest,
      map: copyRawSourceMap(artifact.map),
      bindingReads: artifact.bindingReads,
    });
  }

  /** Detached selections for a bundler. Unlike evidence(), this includes
   * unrequested variants, not source text, operation maps or expression ASTs. */
  public describeCompilation() {
    const compiled = Array.from(this.#pendingByVariant.values(), pending => ({
      disposition: 'compile' as const,
      definitionName: pending.handoff.resourceName,
      sourcePath: pending.templateSourcePath,
      start: pending.handoff.source.source?.start ?? null,
      end: pending.handoff.source.source?.end ?? null,
      carrierSourcePath: pending.carrierSourcePath,
      resourceKey: pending.resourceKey,
      compilerVariantKey: pending.compilerVariantKey,
      digest: this.#evidenceByVariant.get(pending.compilerVariantKey)?.digest ?? null,
    }));
    const preserved = this.#compilationEvidence.preserved.map(resource => ({
      disposition: resource.disposition,
      definitionName: resource.resourceName,
      sourcePath: resource.source?.path ?? null,
      start: resource.source?.start ?? null,
      end: resource.source?.end ?? null,
      carrierSourcePath: resource.address?.sourceAttachment?.carrier.sourceFilePath ?? null,
      resourceKey: resource.address?.definitionProductHandle.toString() ?? null,
      compilerVariantKey: null,
      digest: null,
    }));
    return {
      generation: this.generation,
      fallbackScope: this.#compilationEvidence.fallbackScope,
      resources: [...compiled, ...preserved],
      runtimeConfiguration: this.#runtimeConfigurationEvidence.mode,
      occurrences: this.#runtimeConfigurationEvidence.occurrences.map(
        ({ sourcePath, start, end, disposition, reason }) => ({ sourcePath, start, end, disposition, reason }),
      ),
    };
  }

  public evidence(): SemanticAotArtifactEvidence {
    return {
      generation: this.generation,
      analysisCount: this.analysisCount,
      analysis: this.#analysisEvidence,
      compilation: { ...this.#compilationEvidence },
      artifacts: [...this.#evidenceByVariant.values()].map(entry => ({
        ...entry, map: copyRawSourceMap(entry.map), bindingReads: structuredClone(entry.bindingReads),
      })),
      runtimeConfiguration: {
        ...this.#runtimeConfigurationEvidence,
        nodeObserverLocator: structuredClone(this.#runtimeConfigurationEvidence.nodeObserverLocator),
      },
    };
  }
}

function templateEmissionRequest(pending: PendingResourceArtifact) {
  return {
    spreadLookup: pending.spreadLookup,
    assets: pending.assets,
    handoff: pending.handoff,
    projectRoot: pending.projectRoot,
    sourcePath: pending.templateSourcePath,
    sourceText: pending.sourceText,
  };
}

/** Application-cohort semantic provider structurally compatible with the Vite AOT adapter. */
export class SemanticAotArtifactProvider {
  #latest: BuildPublication | null = null;

  public async openBuild(request: SemanticAotBuildRequest): Promise<SemanticAotBuildSession> {
    const publication: BuildPublication = { session: null };
    this.#latest = publication;
    const root = path.resolve(request.root);
    const { compilationMode, compilerTarget, runtimeTemplates, runtimeConfiguration: requestedConfiguration } =
      readBuildProfile(request, root);
    const storeKey = `aot-build:${createHash('sha256').update(root).digest('hex').slice(0, 24)}`;
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      projectDiscovery: 'single-root',
      excludedWorkspaceRoots: request.outputDirectories,
      storeKey,
    });
    let session: SemanticAotBuildSession;
    let watchRegistered = false;
    try {
      // Pin the control too: a project can explicitly use a development interpretation for editing.
      runtime.frameworkSupport.selectBuildCompilerTarget(compilerTarget);
      let analysis: SemanticAotAnalysisEvidence = {
        depth: 'runtime-topology',
        templateBreadth: 'app-aggregate',
      };
      const appOptions: OpenSemanticAppOptions = {
        analysisDepth: analysis.depth,
        templateAnalysisBreadth: analysis.templateBreadth,
        // Compile the app's admitted resource worlds, not standalone IDE/MCP authoring examples.
        includeAuthoringTemplates: false,
        includeCompilerOccurrencePrecedents: true,
        telemetry: { inquiryProfile: 'aot' },
        nominatedEntry: request.nominatedEntry,
        conventionTransformAdmissions: request.conventionTransformAdmission == null
          ? []
          : [request.conventionTransformAdmission],
      };
      let app = await runtime.openApp(appOptions);
      let analysisCount = 1;
      if (semanticAppNeedsRuntimeCompositionAnalysis(app)) {
        analysis = { depth: 'binding-observation', templateBreadth: 'app-aggregate' };
        app = await runtime.openApp({ ...appOptions, analysisDepth: analysis.depth });
        analysisCount += 1;
      }
      if (request.onWatchFile != null) {
        watchRegistered = true;
        // A missing explicit selector may have no file read: the compiler checks cohort membership.
        const selectors = new Map(runtimeTemplates?.files);
        for (const { fileName } of watchedInputs(app.project)) {
          selectors.delete(canonicalPath(fileName));
          request.onWatchFile(fileName);
        }
        for (const file of selectors.values()) request.onWatchFile(file.replaceAll('\\', '/'));
      }
      const batch = materializeSemanticAppTemplateCompilerHandoffs({
        app,
        includeAuthoringResources: false,
      });
      const compilation = planSemanticAotCompilation(batch.resources, compilationMode, runtimeTemplates);
      const inputs = { root: app.project.rootDir, host: app.project.inputGeneration.host };
      // Compiler replacement is downstream of template compilation. Never report the secondary
      // registration refusal instead of the operation and authored source that caused it.
      assertCompilationAdmission(inputs, compilation, runtimeTemplates, request);
      const hook = batch.potentialRuntimeContentHook;
      if (compilation.fallbackScope === 'template' && compilation.compiled.length > 0 && hook != null) {
        const site = diagnosticSite(inputs, hook.source);
        throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
          `${site.label}: Hybrid compilation cannot confine processContent on '${hook.resourceName}'. `
            + `${hook.demand} Runtime markup may invoke the hook with new inputs and affect compiled siblings. `
            + 'Keep the application under JIT or close the runtime template demand.',
          site.id ?? root, site);
      }
      const fallback = compilation.preserved.find(resource => resource.runtimeFallback != null);
      const advisories = compilation.fallbackScope === 'template'
        ? compilation.preserved.map(resource => templateJitAdvisory(inputs, resource))
        : fallback == null ? [] : [applicationFallbackAdvisory(inputs, fallback)];
      const handoffs = compilation.compiled.map((resource) => resource.value);
      const inconsistent = handoffs.find(handoff => handoff.compilerTarget !== compilerTarget);
      if (inconsistent != null) {
        throw new AotArtifactError('AOT_ARTIFACT_INVALID_HANDOFF',
          `AOT requested '${compilerTarget}' but '${inconsistent.resourceName}' was compiled for '${inconsistent.compilerTarget}'.`, root);
      }
      if (handoffs.some(handoff => handoff.address.sourceAttachment?.templateModuleRole === CustomElementTemplateModuleRole.TemplateValue)) {
        const { typeSystem } = app.emission;
        for (const handoff of handoffs) assertTemplateValueUse(typeSystem, handoff);
      }
      const lookups = collectAotRuntimeLookups(
        root,
        handoffs,
        batch.watcherExpressions,
      );
      // Unconfined hook effects can change any later compilation. Preserve both source and DI configuration as a unit.
      const runtimeConfigurationMode = compilation.fallbackScope !== 'none'
        ? 'preserve'
        : requestedConfiguration;
      const compilerReplacementRefusal = runtimeCompilerReplacementRefusal(
        runtimeConfigurationMode,
        batch.runtimeRegistrationRequirements,
      );
      const spreadClosureRefusal = runtimeSpreadClosureRefusal(runtimeConfigurationMode, handoffs, inputs);
      const runtimeConfiguration = runtimeConfigurationBuildPlan(
        inputs,
        runtimeConfigurationMode,
        materializeSemanticAppStandardConfigurationSourceAttachments(app),
        batch.runtimeRegistrationRequirements,
        lookups,
        compilerReplacementRefusal != null && spreadClosureRefusal != null
          ? { ...compilerReplacementRefusal, summary: compilerReplacementRefusal.summary + ' ' + spreadClosureRefusal.summary }
          : compilerReplacementRefusal ?? spreadClosureRefusal,
        request.development === true,
      );
      const frameworkLinkAdmission = frameworkLinkSessionAdmission({
        compilerTarget: runtime.frameworkSupport.compilerTarget,
        requirements: batch.runtimeRegistrationRequirements,
        runtimeConfiguration: runtimeConfiguration.evidence,
        compilerReplacementRefusal,
        spreadClosureRefusal,
        retainedCompilerRegistrations: collectRetainedCompilerRegistrationPressure(app, new Set(
          runtimeConfiguration.evidence.occurrences
            .filter((occurrence) => occurrence.disposition === 'replaced')
            .map((occurrence) => occurrence.operationProductHandle),
        )),
      });
      // Detach only strings from the generation's immutable input table. Once the runtime retires,
      // neither module traversal order nor a later disk edit may change an emitted source or digest.
      const admittedSources = new Map<string, string>();
      const captureSource = (file: string): string => {
        const key = canonicalPath(file);
        const captured = admittedSources.get(key);
        if (captured != null) return captured;
        const text = app.project.inputGeneration.host.readFile(file);
        if (text == null) {
          throw new AotSourceTransformError('AOT_SOURCE_STALE', `Cannot capture AOT build input '${file}'.`, file);
        }
        admittedSources.set(key, text);
        return text;
      };
      if (compilation.fallbackScope !== 'application') {
        for (const file of batch.compilerResourceSourcePaths) captureSource(file);
      }
      if (compilation.fallbackScope === 'template') {
        for (const resource of compilation.preserved) {
          const attachment = resource.address!.sourceAttachment!;
          captureSource(attachment.carrier.sourceFilePath);
          captureSource(attachment.templateSource!.sourceFilePath);
        }
      }
      for (const replacement of runtimeConfiguration.replacements) captureSource(replacement.sourcePath);
      const pending = compilation.compiled.map((resource): PendingResourceArtifact => {
        if (resource.value == null) {
          throw new Error('Exact semantic AOT handoff unexpectedly has no value.');
        }
        const templateSourcePath = resource.source?.path;
        const attachment = resource.value.address.sourceAttachment;
        if (templateSourcePath == null || attachment == null) {
          throw new AotArtifactError(
            'AOT_ARTIFACT_INVALID_HANDOFF',
            `AOT handoff '${resource.value.resourceName}' has no authored template path or resource source attachment.`,
            root,
          );
        }
        const absoluteTemplateSourcePath = path.isAbsolute(templateSourcePath)
          ? templateSourcePath
          : path.resolve(app.project.rootDir, templateSourcePath);
        const compilerVariantKey = compilerVariantKeyFor(resource.value);
        const carrierSourcePath = path.resolve(attachment.carrier.sourceFilePath);
        captureSource(carrierSourcePath);
        const sourceText = captureSource(absoluteTemplateSourcePath);
        return {
          projectRoot: app.project.rootDir,
          templateSourcePath: absoluteTemplateSourcePath,
          sourceText,
          assets: planTemplateAssets(resource.value, absoluteTemplateSourcePath, sourceText, request.resolveTemplateAssets),
          spreadLookup: lookups.spreadLookup,
          carrierSourcePath,
          resourceKey: resource.value.address.definitionProductHandle,
          compilerVariantKey,
          payloadSpecifier: `${AOT_COMPILER_PATCH_PAYLOAD_MODULE_PREFIX}${compilerVariantKey.slice('sha256:'.length)}`,
          handoff: resource.value,
        };
      });
      const reads = app.project.inputGeneration.readRegisteredInputs();
      const watch = watchedInputs(app.project, reads);
      const resolution = packageResolutionInputs(reads, admittedSources);
      if (request.development && pending.length === 1 && compilation.fallbackScope === 'none'
        && request.frameworkLinks == null && request.nominatedEntry == null) {
        const resource = pending[0]!;
        const proof = hotTemplate(app, templateEmissionRequest(resource), batch.runtimeRegistrationRequirements,
          runtimeConfiguration.evidence, watch, resolution.revision);
        if (proof != null) pending[0] = { ...resource, hotTemplate: proof };
      }
      app.requireCurrent();
      // Computation ids restart in each new runtime. Distinguish builds in evidence only, not emitted bytes.
      const generation = `${randomUUID()}:${app.analysisGenerationReference.computationId}:${app.analysisGenerationReference.runSequence}`;
      session = new SemanticAotBuildSession(
        generation,
        pending,
        runtimeConfiguration,
        analysis,
        admittedSources,
        frameworkLinkAdmission,
        {
          mode: compilationMode,
          fallbackScope: compilation.fallbackScope,
          preserved: compilation.preserved.map((resource) => ({
            resourceName: resource.resourceName,
            address: resource.address,
            source: resource.source?.path == null ? resource.source : {
              ...resource.source,
              path: path.resolve(app.project.rootDir, resource.source.path),
            },
            reasons: resource.reasons,
            disposition: compilation.fallbackScope === 'template' ? 'explicit-runtime'
              : resource.runtimeFallback == null ? 'application-fallback' : 'unsupported-hook',
          })),
        },
        analysisCount,
        advisories,
        watch,
        publication,
        batch.compilerResourceImports,
        resolution,
      );
    } catch (error) {
      // Earlier entrypoint refusals still have boot admissions and configuration reads to watch for repair.
      if (!watchRegistered && request.onWatchFile != null) {
        for (const project of runtime.workspace.projects) {
          for (const { fileName } of watchedInputs(project)) request.onWatchFile(fileName);
        }
      }
      throw error;
    } finally {
      runtime.retireWorkspaceIncarnation();
    }
    publication.session = session;
    return session;
  }

  /** Latest requested build only. Concurrent consumers should read their own session's evidence. */
  public evidence(): SemanticAotArtifactEvidence | null {
    return this.#latest?.session?.evidence() ?? null;
  }
}

interface RuntimeConfigurationSourceSlice {
  readonly sourceFilePath: string;
  readonly start: number;
  readonly end: number;
  readonly oldText: string;
}

type ExactSemanticAotResource = Extract<SemanticAppTemplateCompilerHandoffResource, { readonly value: TemplateCompilerCompiledHandoffValue }>;

export interface SemanticAotCompilationPlan {
  readonly fallbackScope: SemanticAotCompilationEvidence['fallbackScope'];
  readonly compiled: readonly ExactSemanticAotResource[];
  readonly preserved: readonly SemanticAppTemplateCompilerHandoffResource[];
  readonly unavailable: readonly SemanticAppTemplateCompilerHandoffResource[];
}

interface RuntimeTemplateSelection {
  readonly root: string;
  readonly files: ReadonlyMap<string, string>;
}

function assertCompilationAdmission(
  inputs: DiagnosticInputs,
  compilation: SemanticAotCompilationPlan,
  selection: RuntimeTemplateSelection | null,
  request: SemanticAotBuildRequest,
): void {
  let conflict: SemanticAppTemplateCompilerHandoffResource | undefined;
  if (compilation.unavailable.length > 0) {
    // The JIT loader can supply shadowOptions from HTML. A slot rejection against an incomplete
    // definition is not proof of invalid source. Still refuse it, even for an all-runtime selection.
    const blockers = selection == null ? compilation.unavailable : compilation.unavailable.filter(resource => {
      const file = resource.address?.sourceAttachment?.templateSource?.sourceFilePath;
      const rejection = resource.reasons.find(reason => frameworkRejection(reason) != null);
      return resource.unrepresentedHtmlDeclaration == null || file == null || !selection.files.has(canonicalPath(file))
        || rejection?.frontierCause?.frontierKind !== 'native-slot-without-shadow-dom-invalid';
    });
    if (blockers.length > 0) {
      // The same admission policy must allow the proposed change. Include open siblings
      // and the unfiltered blockers: a runtime hook is not a remedy for invalid source.
      const alternative = planSemanticAotCompilation(compilation.unavailable, 'compatible');
      const recovery = alternative.fallbackScope === 'application' && alternative.unavailable.length === 0 ? request : null;
      throw unavailableHandoffError(inputs, blockers, recovery);
    }
    conflict = compilation.unavailable[0];
  } else if (compilation.fallbackScope === 'template' && compilation.compiled.length > 0) {
    conflict = compilation.preserved.find(resource => resource.unrepresentedHtmlDeclaration != null);
  }
  if (conflict == null) return;
  const declaration = conflict.unrepresentedHtmlDeclaration!;
  const site = diagnosticSite(inputs, { path: conflict.source!.path, ...declaration });
  throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
    `${site.label}: Hybrid compilation cannot preserve '${declaration.name}' metadata on '${conflict.resourceName}'. `
      + 'The HTML loader adds it to the runtime definition, but template analysis and compiled callers do not see it. '
      + 'Declare the metadata on the component class instead or keep the application under JIT.',
    site.id ?? inputs.root, site);
}

/** JS callers also use this port directly. Validate and capture the profile before opening the application. */
function readBuildProfile(request: SemanticAotBuildRequest, root: string) {
  const { compilationMode = 'strict', runtimeConfiguration = 'preserve', compilerTarget = 'rc2',
    runtimeTemplates, sourcemap } = request;
  if (compilationMode !== 'strict' && compilationMode !== 'compatible' && compilationMode !== 'hybrid') {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Set compilationMode to "strict", "compatible" or "hybrid".', root);
  }
  if (runtimeConfiguration !== 'preserve' && runtimeConfiguration !== 'replace-explicit'
    && runtimeConfiguration !== 'require-replaceable') {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Set runtimeConfiguration to "preserve", "replace-explicit" or "require-replaceable".', root);
  }
  if (compilerTarget !== 'rc2' && compilerTarget !== 'post-rc2-preview') {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Set compilerTarget to "rc2" or "post-rc2-preview".', root);
  }
  if (sourcemap !== undefined && typeof sourcemap !== 'boolean' && sourcemap !== 'hidden' && sourcemap !== 'inline') {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Set sourcemap to a boolean, "hidden" or "inline".', root);
  }
  if (compilationMode !== 'hybrid') {
    if (runtimeTemplates !== undefined) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
        'runtimeTemplates requires compilationMode: "hybrid".', root);
    }
    return { compilationMode, runtimeConfiguration, compilerTarget, runtimeTemplates: null };
  }
  if (runtimeConfiguration !== 'preserve' || request.frameworkLinks !== undefined) {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Hybrid compilation requires runtimeConfiguration: "preserve" and no frameworkLinks. '
        + 'Runtime templates need the original template compiler and expression parser.', root);
  }
  if (!Array.isArray(runtimeTemplates) || runtimeTemplates.length === 0) {
    throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
      'Hybrid compilation requires at least one root-relative .html path in runtimeTemplates.', root);
  }
  const files = new Map<string, string>();
  for (const selector of runtimeTemplates) {
    if (!isExactRuntimeTemplatePath(selector)) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
        'Each runtimeTemplates entry must be an exact root-relative .html path without patterns, queries or parent traversal.', root);
    }
    const file = path.resolve(root, selector.replaceAll('\\', '/'));
    const key = canonicalPath(file);
    if (files.has(key)) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE', `Duplicate runtimeTemplates entry for '${file}'.`, file);
    }
    files.set(key, file);
  }
  return { compilationMode, runtimeConfiguration, compilerTarget, runtimeTemplates: { root, files } };
}

/**
 * Select a whole source-owned definition, never an inner projection, TC or local-template subtree.
 * The loader routes HTML by path; a command naming a shared path cannot distinguish its consumers.
 */
function planHybridTemplates(
  resources: readonly ExactSemanticAotResource[],
  selection: RuntimeTemplateSelection,
): SemanticAotCompilationPlan {
  const byTemplate = groupPendingByPath(
    resources.filter(resource => resource.source?.path != null),
    resource => path.resolve(selection.root, resource.source!.path!),
  );
  const preserved = new Set<ExactSemanticAotResource>();
  const targets = new Set<string>();
  for (const [key, file] of selection.files) {
    const candidates = byTemplate.get(key) ?? [];
    if (candidates.length !== 1) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
        `runtimeTemplates entry '${file}' must identify one admitted application template; found ${candidates.length} resource variants.`, file);
    }
    const resource = candidates[0]!;
    const attachment = resource.address?.sourceAttachment;
    if (attachment?.templateSource == null || canonicalPath(attachment.templateSource.sourceFilePath) !== key
      || (attachment.templateModuleRole !== CustomElementTemplateModuleRole.TemplateValue
        && attachment.templateModuleRole !== CustomElementTemplateModuleRole.DefinitionModule)) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
        `Runtime template '${file}' has no independent external HTML module for '${resource.resourceName}'.`, file);
    }
    preserved.add(resource);
    if (attachment.targetIdentityHandle != null) targets.add(attachment.targetIdentityHandle);
  }
  const compiled = resources.filter(resource => !preserved.has(resource));
  for (const resource of compiled) {
    const attachment = resource.address?.sourceAttachment;
    if (attachment?.targetIdentityHandle != null && targets.has(attachment.targetIdentityHandle)) {
      throw new AotArtifactError('AOT_ARTIFACT_UNSUPPORTED_VALUE',
        `AOT resource '${resource.resourceName}' shares its definition target with a selected runtime template.`,
        attachment.carrier.sourceFilePath);
    }
  }
  return { fallbackScope: 'template', compiled, preserved: [...preserved], unavailable: [] };
}

/** An unsupported hook has no confinement proof: compatible realization preserves the entire application. */
export function planSemanticAotCompilation(
  resources: readonly SemanticAppTemplateCompilerHandoffResource[],
  mode: SemanticAotCompilationMode,
  runtimeTemplates: RuntimeTemplateSelection | null = null,
): SemanticAotCompilationPlan {
  const applicationFallback = mode === 'compatible' && resources.some(resource =>
    resource.state === TemplateCompilerCompiledHandoffState.Open && resource.runtimeFallback != null
  );
  // Open sibling analysis may be unnecessary under JIT. Demonstrated failures and compiler-integrity/lowering
  // refusals remain build blockers; preserving source must not hide them behind another resource's fallback.
  const unavailable = resources.filter(resource => resource.state !== TemplateCompilerCompiledHandoffState.Exact
    && (!applicationFallback || resource.state !== TemplateCompilerCompiledHandoffState.Open
      || resource.reasons.some(reason => reason.frontierCause?.issue != null || frameworkRejection(reason) != null)));
  const compiled = resources.filter((resource): resource is ExactSemanticAotResource =>
    resource.state === TemplateCompilerCompiledHandoffState.Exact && !applicationFallback
  );
  // Hybrid is a deliberate execution choice, not a way to retry a failed semantic analysis.
  // Validate the entire cohort first: even an uncompiled hook may affect a compiled sibling.
  if (mode === 'hybrid' && unavailable.length === 0) {
    if (runtimeTemplates == null) throw new Error('Hybrid compilation has no runtime template selection.');
    return planHybridTemplates(compiled, runtimeTemplates);
  }
  return {
    fallbackScope: applicationFallback ? 'application' : 'none',
    compiled,
    preserved: applicationFallback ? resources : [],
    unavailable,
  };
}

interface RuntimeConfigurationRefusal {
  readonly reasonKind: string;
  readonly summary: string;
}

interface RuntimeConfigurationOccurrencePlan {
  readonly attachment: StandardConfigurationSourceAttachment;
  readonly locus: RuntimeConfigurationSourceSlice | null;
  readonly source: RuntimeConfigurationSourceSlice | null;
  readonly carrierKind: StandardConfigurationSourceCarrierKind;
  readonly coercion: { readonly enableCoercion: boolean; readonly coerceNullish: boolean } | null;
  readonly artifact: AotRuntimeConfigurationModuleArtifact | null;
  refusal: RuntimeConfigurationRefusal | null;
  replace: boolean;
}

function runtimeConfigurationBuildPlan(
  inputs: DiagnosticInputs,
  mode: SemanticAotRuntimeConfigurationMode,
  attachments: readonly StandardConfigurationSourceAttachment[],
  requirements: SemanticAppRuntimeRegistrationRequirements,
  lookups: AotRuntimeLookupDemand,
  compilerReplacementRefusal: RuntimeConfigurationRefusal | null,
  development: boolean,
): RuntimeConfigurationBuildPlan {
  // Keep the module shared across equal plans. In a mixed cohort only a replaced
  // browser facade needs to establish the default browser platform.
  const usage = mode === 'require-replaceable' && attachments.some(({ carrier }) =>
    carrier.carrierKind === StandardConfigurationSourceCarrierKind.BrowserFacadeDefault
  ) ? 'facade' : 'explicit';
  const registrations = aotRuntimeRegistrationPlan(requirements, development);
  const occurrences = attachments.map((attachment): RuntimeConfigurationOccurrencePlan => {
    const carrier = attachment.carrier;
    const locus = carrier.carrierKind === StandardConfigurationSourceCarrierKind.ExplicitRegistrationValue
      ? carrier.valueExpression
      : carrier.source;
    const source = carrier.carrierKind === StandardConfigurationSourceCarrierKind.ExplicitRegistrationValue
      ? carrier.valueExpression
      : carrier.carrierKind === StandardConfigurationSourceCarrierKind.BrowserFacadeDefault
        ? carrier.facadeReference
        : carrier.source;
    let refusal: RuntimeConfigurationRefusal | null = null;
    if (carrier.carrierKind === StandardConfigurationSourceCarrierKind.Unavailable) {
      refusal = {
        reasonKind: carrier.reason.reasonKind,
        summary: carrier.reason.summary,
      };
    } else if (carrier.carrierKind === StandardConfigurationSourceCarrierKind.BrowserFacadeDefault && !carrier.replaceable) {
      refusal = {
        reasonKind: carrier.reason?.reasonKind ?? 'browser-facade-reference-unavailable',
        summary: carrier.reason?.summary ?? 'The browser Aurelia facade has no exact replaceable source reference.',
      };
    }
    if (refusal == null && compilerReplacementRefusal != null) {
      refusal = compilerReplacementRefusal;
    }
    const coercion = closedRuntimeCoercion(attachment);
    if (refusal == null && coercion == null) {
      refusal = {
        reasonKind: 'open-coercion',
        summary: `StandardConfiguration coercion is not statically closed (${attachment.openSummary ?? 'open configured value'}).`,
      };
    }
    if (
      refusal == null
      && (
        attachment.coverageState !== FrameworkDiEffectCoverageState.Closed
        || attachment.openSummary != null
      )
    ) {
      refusal = {
        reasonKind: 'incomplete-effect-coverage',
        summary: `StandardConfiguration effect coverage is '${attachment.coverageState}'${
          attachment.openSummary == null ? '' : `: ${attachment.openSummary}`
        }`,
      };
    }
    const artifact = refusal == null && coercion != null && mode !== 'preserve'
      ? emitRuntimeConfiguration(
          new AotRuntimeConfigurationPlan(lookups.expressions, coercion, registrations, lookups.spreadLookup),
          usage,
        )
      : null;
    return {
      attachment,
      locus,
      source,
      carrierKind: carrier.carrierKind,
      coercion,
      artifact,
      refusal,
      replace: false,
    };
  });

  const candidatesBySlice = new Map<string, RuntimeConfigurationOccurrencePlan[]>();
  if (mode !== 'preserve') {
    for (const occurrence of occurrences) {
      if (occurrence.source == null || occurrence.artifact == null || occurrence.refusal != null) continue;
      if (
        mode === 'replace-explicit'
        && occurrence.carrierKind !== StandardConfigurationSourceCarrierKind.ExplicitRegistrationValue
      ) continue;
      const key = `${occurrence.carrierKind}\0${configurationSliceKey(occurrence.source)}`;
      const group = candidatesBySlice.get(key) ?? [];
      group.push(occurrence);
      candidatesBySlice.set(key, group);
    }
  }

  const replacements: PendingRuntimeConfigurationReplacement[] = [];
  const artifacts = new Map<string, AotRuntimeConfigurationModuleArtifact>();
  const moduleEvidence = new Map<string, SemanticAotRuntimeConfigurationEvidence['modules'][number]>();
  for (const candidates of candidatesBySlice.values()) {
    const moduleSpecifiers = new Set(candidates.map((candidate) => candidate.artifact!.moduleId));
    if (moduleSpecifiers.size !== 1) {
      const refusal = {
        reasonKind: 'conflicting-closed-coercion-plan',
        summary: 'One authored StandardConfiguration expression produces different closed coercion plans across active app worlds.',
      };
      for (const candidate of candidates) candidate.refusal = refusal;
      continue;
    }
    const selected = candidates[0]!;
    const source = selected.source!;
    const artifact = selected.artifact!;
    for (const candidate of candidates) candidate.replace = true;
    const replacementSource = {
      start: source.start,
      end: source.end,
      oldText: source.oldText,
    };
    replacements.push({
      sourcePath: path.resolve(source.sourceFilePath),
      configuration: selected.carrierKind === StandardConfigurationSourceCarrierKind.ExplicitRegistrationValue
        ? {
            value: replacementSource,
            moduleSpecifier: artifact.moduleId,
            expectedDigest: artifact.digest,
            exportName: 'AotConfiguration',
          }
        : null,
      browserFacade: selected.carrierKind === StandardConfigurationSourceCarrierKind.BrowserFacadeDefault
        ? {
            reference: replacementSource,
            moduleSpecifier: artifact.moduleId,
            expectedDigest: artifact.digest,
            exportName: 'AotBrowserAurelia',
          }
        : null,
    });
    artifacts.set(artifact.moduleId, artifact);
    const coercion = selected.coercion!;
    moduleEvidence.set(artifact.moduleId, {
      moduleSpecifier: artifact.moduleId,
      planDigest: artifact.planDigest,
      digest: artifact.digest,
      enableCoercion: coercion.enableCoercion,
      coerceNullish: coercion.coerceNullish,
      spreadLookup: artifact.spreadLookup,
      expressionCount: artifact.expressionCount,
      registrations: artifact.registrations,
    });
  }

  if (mode === 'require-replaceable') {
    const refused = occurrences.filter((occurrence) => !occurrence.replace);
    if (refused.length > 0) {
      throw unavailableRuntimeConfigurationError(inputs, refused);
    }
  }

  return {
    replacements: replacements.sort((left, right) =>
      canonicalPath(left.sourcePath).localeCompare(canonicalPath(right.sourcePath))
      || runtimeReplacementStart(left) - runtimeReplacementStart(right)
    ),
    artifacts,
    evidence: {
      mode,
      nodeObserverLocator: requirements.nodeObserverLocator,
      occurrences: occurrences.map((occurrence) => ({
        operationProductHandle: occurrence.attachment.operationProductHandle,
        operationOrdinal: occurrence.attachment.operationOrdinal,
        carrierKind: occurrence.carrierKind,
        coverageState: occurrence.attachment.coverageState,
        openSummary: occurrence.attachment.openSummary,
        nestedDiCoverageState: occurrence.attachment.nestedDiCoverageState,
        nestedDiOpenSummary: occurrence.attachment.nestedDiOpenSummary,
        sourcePath: occurrence.locus == null ? null : path.resolve(occurrence.locus.sourceFilePath),
        start: occurrence.locus?.start ?? null,
        end: occurrence.locus?.end ?? null,
        disposition: mode === 'preserve' || (
          mode === 'replace-explicit'
          && occurrence.carrierKind !== StandardConfigurationSourceCarrierKind.ExplicitRegistrationValue
        )
          ? 'preserved'
          : occurrence.replace
            ? 'replaced'
            : 'non-replaceable',
        moduleSpecifier: occurrence.replace ? occurrence.artifact!.moduleId : null,
        reasonKind: occurrence.refusal?.reasonKind ?? null,
        reason: occurrence.refusal?.summary ?? null,
      })),
      modules: [...moduleEvidence.values()].sort((left, right) =>
        left.moduleSpecifier.localeCompare(right.moduleSpecifier)
      ),
    },
  };
}

export function runtimeSpreadClosureRefusal(
  mode: SemanticAotRuntimeConfigurationMode,
  handoffs: readonly TemplateCompilerCompiledHandoffValue[],
  inputs: DiagnosticInputs,
): RuntimeConfigurationRefusal | null {
  if (mode === 'preserve') return null;
  const unavailable = handoffs.filter((handoff) => handoff.spreadClosure.state !== 'exact');
  if (unavailable.length === 0) return null;
  const detail = unavailable.map((handoff) => {
    const closure = handoff.spreadClosure;
    const reasons = closure.reasons.map((reason) => {
      const site = diagnosticSite(inputs, reason.source?.path == null ? handoff.source.source : reason.source);
      return `${site.label}: ${reason.summary} [${reason.reasonKind}]`;
    });
    return `${handoff.resourceName}: ${closure.state}${reasons.length === 0 ? '' : ` (${reasons.join('; ')})`}`;
  });
  return {
    reasonKind: 'runtime-spread-closure-nonexact',
    summary: `Generated AotTemplateCompiler requires exact runtime spread closure; ${detail.join('; ')}.`,
  };
}

const runtimeCompilerReplacementBlockers = new Set<RuntimeRegistrationRequirementReasonKind>([
  RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
  RuntimeRegistrationRequirementReasonKind.CompilerCohortIncomplete,
  RuntimeRegistrationRequirementReasonKind.RegistrationPressureOpen,
  RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired,
  RuntimeRegistrationRequirementReasonKind.ProgrammaticUseOpen,
]);

/** Refuse the lookup-only compiler when typed app-wide pressure still requires a general runtime compiler. */
export function runtimeCompilerReplacementRefusal(
  mode: SemanticAotRuntimeConfigurationMode,
  requirements: SemanticAppRuntimeRegistrationRequirements,
): RuntimeConfigurationRefusal | null {
  if (mode === 'preserve') return null;
  const reasons = [...new Map([
    ...requirements.resources.reasons,
    ...requirements.renderers.reasons,
    ...requirements.eventModifier.reasons,
  ].filter((reason) => runtimeCompilerReplacementBlockers.has(reason.reasonKind)).map((reason) => [
    JSON.stringify([reason.reasonKind, reason.stableKeys]),
    reason,
  ])).values()];
  if (reasons.length === 0) return null;
  return {
    reasonKind: 'runtime-template-compiler-closure-open',
    summary: `Generated AotTemplateCompiler cannot replace the general runtime compiler. ${reasons.map((reason) =>
      `${reason.summary} [${reason.reasonKind}]`
    ).join('; ')}`,
  };
}

export function frameworkLinkSessionAdmission(request: {
  readonly compilerTarget?: TemplateCompilerCompiledHandoffValue['compilerTarget'];
  readonly requirements: SemanticAppRuntimeRegistrationRequirements;
  readonly runtimeConfiguration: SemanticAotRuntimeConfigurationEvidence;
  readonly compilerReplacementRefusal: RuntimeConfigurationRefusal | null;
  readonly spreadClosureRefusal: RuntimeConfigurationRefusal | null;
  readonly retainedCompilerRegistrations: readonly RuntimeRegistrationRequirementReason[];
}): AotFrameworkLinkSessionAdmission {
  if (request.compilerTarget != null && request.compilerTarget !== 'rc2') {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-compiler-target-unsupported',
      reason: `The RC.2 framework link recipe cannot replace modules for '${request.compilerTarget}'. Use unlinked AOT.`,
    };
  }
  if (request.compilerReplacementRefusal != null) {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-compiler-closure-open',
      reason: request.compilerReplacementRefusal.summary,
    };
  }
  if (request.spreadClosureRefusal != null) {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-spread-closure-open',
      reason: request.spreadClosureRefusal.summary,
    };
  }
  if (request.retainedCompilerRegistrations.length > 0) {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-retained-compiler-registration',
      reason: request.retainedCompilerRegistrations.map((entry) => entry.summary).join(' '),
    };
  }
  const selections: readonly (readonly [string, RuntimeRegistrationRequirementSelection])[] = [
    ['resources', request.requirements.resources],
    ['renderers', request.requirements.renderers],
    ['event-modifier', request.requirements.eventModifier],
  ];
  const nonExactSelections = selections.filter((entry) =>
    entry[1].selectionKind !== RuntimeRegistrationRequirementSelectionKind.ExactLeaves
  );
  if (nonExactSelections.length > 0) {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-registration-selection-nonexact',
      reason: `Framework linking requires exact resources, renderers, and event-modifier selections; nonexact: ${nonExactSelections.map(([name]) => name).join(', ')}.`,
    };
  }
  const runtimeConfiguration = request.runtimeConfiguration;
  if (
    runtimeConfiguration.mode === 'preserve'
    || runtimeConfiguration.occurrences.length === 0
    || runtimeConfiguration.modules.length === 0
    || runtimeConfiguration.occurrences.some((occurrence) => occurrence.disposition !== 'replaced')
  ) {
    return {
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-configuration-not-fully-replaced',
      reason: 'Framework linking requires every active runtime configuration occurrence to use the generated AOT parser and compiler registrations.',
    };
  }
  return { state: 'admitted' };
}

interface AotRuntimeLookupDemand {
  readonly expressions: readonly AotRuntimeExpressionEntry[];
  readonly spreadLookup: boolean;
}

/** One whole-app walk: a spread plan in one definition can consume the identity of another. */
export function collectAotRuntimeLookups(
  root: string,
  handoffs: readonly TemplateCompilerCompiledHandoffValue[],
  watcherExpressions: readonly AotRuntimeExpressionEntry[] = [],
): AotRuntimeLookupDemand {
  let spreadLookup = false;
  const entries = new Map<string, { readonly entry: AotRuntimeExpressionEntry; readonly ast: string }>();
  const add = (entry: AotRuntimeExpressionEntry): void => {
    const key = `${entry.expressionType}\0${entry.source}`;
    const ast = emitAotJavaScriptValue(entry.value, root);
    const previous = entries.get(key);
    if (previous != null && previous.ast !== ast) {
      throw new AotArtifactError(
        'AOT_ARTIFACT_INVALID_HANDOFF',
        `AOT runtime parser demands disagree on precompiled ${entry.expressionType} source ${JSON.stringify(entry.source)}.`,
        root,
      );
    }
    if (previous == null) entries.set(key, { entry, ast });
  };
  // Controllers ask for string watch expressions independently of template
  // instructions, including on custom attributes with no template of their own.
  for (const expression of watcherExpressions) add(expression);
  const visit = (instruction: TemplateCompilerCompiledHandoffInstructionValue): void => {
    if (instruction.type === TemplateCompilerFrameworkInstructionType.TranslationBinding) {
      add({ expressionType: 'Interpolation', source: instruction.from.value, value: instruction.from.interpolation });
    }
    if ('spreadPlan' in instruction && instruction.spreadPlan != null) {
      spreadLookup = true;
      for (const spreadCase of instruction.spreadPlan.cases) {
        for (const expression of spreadCase.residualExpressions) add(expression);
      }
    }
  };
  for (const handoff of handoffs) {
    if (handoff.spreadClosure.state === 'exact') {
      for (const expression of handoff.spreadClosure.directExpressions) add(expression);
    } else {
      // The preserve profile can keep a general compiler. Do not elide metadata on an open closure.
      spreadLookup = true;
    }
    visitCompiledHandoffInstructions(handoff, visit);
  }
  const expressions = [...entries.values()]
    .map((value) => value.entry)
    .sort((left, right) =>
      left.expressionType.localeCompare(right.expressionType) || left.source.localeCompare(right.source)
    );
  return { expressions, spreadLookup };
}

function aotRuntimeRegistrationPlan(
  requirements: SemanticAppRuntimeRegistrationRequirements,
  development: boolean,
): AotRuntimeRegistrationPlan {
  return {
    resources: aotRuntimeRegistrationSelection(requirements.resources),
    // Dev ListenerBinding asks for the handler and warns even on an unmodified click.
    // Retain the real registration when serving, without changing production pruning.
    eventModifier: development
      ? aotRuntimeRegistrationReference(requirements.eventModifier.conservativeGroup)
      : aotEventModifierRegistration(requirements.eventModifier),
    renderers: aotRuntimeRegistrationSelection(requirements.renderers),
  };
}

function aotRuntimeRegistrationSelection(
  selection: RuntimeRegistrationRequirementSelection,
): AotRuntimeRegistrationSelection {
  return selection.selectionKind === RuntimeRegistrationRequirementSelectionKind.ExactLeaves
    ? { kind: 'exact-leaves', leaves: selection.leaves.map(aotRuntimeRegistrationReference) }
    : { kind: 'conservative-group', group: aotRuntimeRegistrationReference(selection.conservativeGroup) };
}

function aotEventModifierRegistration(
  selection: RuntimeRegistrationRequirementSelection,
): AotRuntimeRegistrationReference | null {
  if (selection.selectionKind === RuntimeRegistrationRequirementSelectionKind.ConservativeGroup) {
    return aotRuntimeRegistrationReference(selection.conservativeGroup);
  }
  if (selection.leaves.length > 1) {
    throw new Error('Semantic runtime registration requirements selected more than one event-modifier registration.');
  }
  return selection.leaves[0] == null ? null : aotRuntimeRegistrationReference(selection.leaves[0]);
}

function aotRuntimeRegistrationReference(
  reference: { readonly moduleSpecifier: string; readonly exportName: string },
): AotRuntimeRegistrationReference {
  return { moduleSpecifier: reference.moduleSpecifier, exportName: reference.exportName };
}

function closedRuntimeCoercion(
  attachment: StandardConfigurationSourceAttachment,
): { readonly enableCoercion: boolean; readonly coerceNullish: boolean } | null {
  if (
    attachment.coercion.enableCoercion.state === FrameworkCapabilityConfigurationState.Open
    || attachment.coercion.coerceNullish.state === FrameworkCapabilityConfigurationState.Open
  ) {
    return null;
  }
  return {
    enableCoercion: attachment.coercion.enableCoercion.recoveryValue,
    coerceNullish: attachment.coercion.coerceNullish.recoveryValue,
  };
}

function runtimeReplacementStart(replacement: PendingRuntimeConfigurationReplacement): number {
  return replacement.configuration?.value.start ?? replacement.browserFacade?.reference.start ?? -1;
}

function configurationSliceKey(source: RuntimeConfigurationSourceSlice): string {
  return `${canonicalPath(source.sourceFilePath)}\0${source.start}\0${source.end}\0${source.oldText}`;
}

function unavailableRuntimeConfigurationError(
  inputs: DiagnosticInputs,
  occurrences: readonly RuntimeConfigurationOccurrencePlan[],
): AotArtifactError {
  const failures = occurrences.map(({ locus, carrierKind, refusal }) => {
    const site = diagnosticSite(inputs, locus == null ? null : {
      path: locus.sourceFilePath, start: locus.start, end: locus.end,
    });
    return { site, message: `${site.label} [${carrierKind}]: ${refusal?.summary ?? 'no exact replacement plan'}` };
  });
  const primary = failures[0]!.site;
  return new AotArtifactError(
    'AOT_ARTIFACT_UNSUPPORTED_VALUE',
    "AOT runtime configuration 'require-replaceable' could not replace StandardConfiguration. "
      + "Use 'preserve' to keep the runtime services. "
      + failures.map(failure => failure.message).join('; '),
    primary.id ?? inputs.root,
    primary,
  );
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value).replaceAll('\\', '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function compilerVariantKeyFor(handoff: TemplateCompilerCompiledHandoffValue): string {
  const address = handoff.address;
  const digest = createHash('sha256')
    .update(address.definitionProductHandle)
    .update('\0')
    .update(address.compilerWorldProductHandle)
    .update('\0')
    .update(handoff.source.authoredSourceRevision)
    .update('\0')
    .update(handoff.schemaVersion)
    .update('\0')
    .update(handoff.compilerTarget)
    .digest('hex');
  return `sha256:${digest}`;
}

function requiresCarrierCompilerPatch(artifact: PendingResourceArtifact): boolean {
  return artifact.handoff.address.sourceAttachment?.templateModuleRole
    !== CustomElementTemplateModuleRole.DefinitionModule;
}

function rootDefinition(handoff: TemplateCompilerCompiledHandoffValue) {
  const root = handoff.definitions.find((definition) => definition.definitionId === handoff.rootDefinitionId);
  if (root == null) {
    throw new AotArtifactError(
      'AOT_ARTIFACT_INVALID_HANDOFF',
      `AOT handoff '${handoff.resourceName}' has no root definition.`,
      handoff.source.source?.path ?? '(unknown source)',
    );
  }
  return root;
}

/** Collapse compiler-world variants only when they produce the same exact payload for one resource carrier. */
export function collapseEquivalentAotResourcePlans(
  sourcePath: string,
  plans: readonly AotSourceTransformResourcePlan[],
): readonly AotSourceTransformResourcePlan[] {
  const byResource = new Map<string, AotSourceTransformResourcePlan[]>();
  for (const plan of plans) {
    const variants = byResource.get(plan.resourceKey) ?? [];
    variants.push(plan);
    byResource.set(plan.resourceKey, variants);
  }
  const collapsed: AotSourceTransformResourcePlan[] = [];
  for (const [resourceKey, variants] of byResource) {
    const ordered = [...variants].sort((left, right) =>
      left.compilerVariantKey.localeCompare(right.compilerVariantKey)
    );
    const selected = ordered[0]!;
    const incompatible = ordered.find((candidate) =>
      candidate.payloadDigest !== selected.payloadDigest
      || candidate.carrierKind !== selected.carrierKind
      || candidate.carrier.start !== selected.carrier.start
      || candidate.carrier.end !== selected.carrier.end
      || candidate.carrier.oldText !== selected.carrier.oldText
    );
    if (incompatible != null) {
      throw new AotSourceTransformError(
        'AOT_SOURCE_INVALID_PLAN',
        `Resource '${resourceKey}' has non-equivalent compiler variants '${selected.compilerVariantKey}' and '${incompatible.compilerVariantKey}' in one runtime module.`,
        sourcePath,
        resourceKey,
      );
    }
    collapsed.push(selected);
  }
  return collapsed.sort((left, right) =>
    left.carrier.start - right.carrier.start
    || right.carrier.end - left.carrier.end
    || left.compilerVariantKey.localeCompare(right.compilerVariantKey)
  );
}

/** Refuse the known pre-conventions TDZ shape until conventions expose a cooperative post-transform attachment hook. */
export function validateAotCarrierPatchHandoff(
  handoff: TemplateCompilerCompiledHandoffValue,
  sourcePath: string,
): void {
  const attachment = handoff.address.sourceAttachment;
  if (attachment?.carrierKind !== ResourceCarrierKind.Convention) return;
  const root = rootDefinition(handoff);
  const inFileDependency = root.header.dependencies.find((dependency) =>
    dependency.localName != null
    && dependency.moduleKey != null
    && normalizeModuleKey(dependency.moduleKey) === normalizeModuleKey(attachment.owningModuleKey)
  );
  if (inFileDependency == null) return;
  const dependencyName = inFileDependency.localName ?? '(anonymous dependency)';
  throw new AotArtifactError(
    'AOT_ARTIFACT_UNSUPPORTED_HEADER',
    `Convention resource '${handoff.resourceName}' has in-file dependency '${dependencyName}'. Aurelia conventions may relocate the class after the authored AOT attachment point.`,
    sourcePath,
  );
}

function groupPendingByPath<T>(
  pending: readonly T[],
  selectPath: (artifact: T) => string,
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const artifact of pending) {
    const key = canonicalPath(selectPath(artifact));
    const group = groups.get(key) ?? [];
    group.push(artifact);
    groups.set(key, group);
  }
  return groups;
}

function copyRawSourceMap(map: AotRawSourceMap): AotRawSourceMap {
  return {
    version: 3,
    file: map.file,
    sources: [...map.sources],
    sourcesContent: [...map.sourcesContent],
    names: [...map.names],
    mappings: map.mappings,
  };
}

function normalizeModuleKey(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//u, '').toLowerCase();
}
