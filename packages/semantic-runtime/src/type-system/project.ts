import type { ProjectCompilerConfiguration } from '../boot/project-compiler-options.js';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import type {
  ProjectBootFrame,
  SourceFileAdmission,
} from '../boot/frames.js';
import type { AuthoredSourceBoundary } from '../boot/source-boundary.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import {
  normalizeModuleKey,
} from '../evaluation/module-graph.js';
import {
  isStaticEvaluationSource,
  type StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import {
  SourceFileRole,
  type SourceFileAddress,
} from '../kernel/address.js';
import type { ComputationReadValidationScope } from '../kernel/computation-lifecycle.js';
import type {
  SemanticRuntimeProjectInputGeneration,
  SemanticRuntimeProjectInputRead,
  SemanticRuntimeProjectInputReadScope,
} from '../kernel/project-input.js';
import { ImmutableMapView } from '../kernel/immutable-map-view.js';
import { sourceTextContentRevision } from '../kernel/source-text-revision.js';
import { ProjectModuleResolver, type ProjectPackageEdge, type ProjectPackageSelector } from '../project-analysis/project-module-resolution.js';
import { typeSystemProjectOptions } from './project-options.js';
import {
  diffCompilerHostSourceFileCacheStats,
  sameScriptPackage,
  sharedCompilerHostSourceFileCache,
  type TypeSystemCompilerHostSourceFileCacheStats,
} from './compiler-host-source-file-cache.js';
import {
  canonicalTypeSystemPath,
  canonicalTypeSystemSourcePath,
  isDefaultLibrarySourceFile,
  sameTypeSystemSourcePath,
} from './source-file-path.js';
import {
  typeSystemOverlaySegmentAt,
  type TypeSystemOverlaySource,
  type TypeSystemOverlaySourceSegment,
} from './overlay.js';
import { checkerConstructReturnTypeUnion } from './checker-signature-parameters.js';
import {
  readTypeSystemTypeScriptEnvironment,
  type TypeSystemTypeScriptEnvironment,
} from './typescript-environment.js';
import {
  typeSystemProjectEpochForChecker,
  type TypeSystemProjectEpoch,
} from './checker-epoch.js';
import {
  CheckerDeclarationSourceContext,
  registerCheckerDeclarationSourceContext,
} from './declaration-source.js';
import type { TypeSystemProgramSourceCatalog } from './program-source-authority.js';
import {
  type AdmittedProgramSources,
  normalizeTypeSystemSourceFileName,
  typeSystemBootSourceAdmissionIndex,
  typeSystemEvaluationSourceAdmissionIndex,
} from './source-path-index.js';
import {
  readTypeSystemRelatedMemberFamily,
  TypeSystemRelatedMemberFamilyReadState,
  type TypeSystemRelatedMemberFamilyRead,
} from './related-member-symbols.js';
export {
  clearTypeSystemCompilerHostSourceFileCache,
  readTypeSystemCompilerHostSourceFileCacheOverview,
} from './compiler-host-source-file-cache.js';
export type {
  TypeSystemCompilerHostSourceFileCacheClearPolicy,
  TypeSystemCompilerHostSourceFileCacheClearSummary,
  TypeSystemCompilerHostSourceFileCacheOverview,
  TypeSystemCompilerHostSourceFileCacheStats,
} from './compiler-host-source-file-cache.js';

export type TypeSystemProjectPhaseName =
  | 'evaluated-source-index'
  | 'project-options'
  | 'overlay-source-index'
  | 'compiler-host'
  | 'program'
  | 'checker';

export interface TypeSystemProjectPhaseTiming {
  readonly name: TypeSystemProjectPhaseName;
  readonly milliseconds: number;
  readonly itemCount?: number;
}

export interface TypeSystemProgramSourceFileStats {
  readonly total: number;
  readonly evaluatedSources: number;
  readonly overlaySources: number;
  readonly projectSources: number;
  readonly nodeModuleSources: number;
  readonly declarationSources: number;
  readonly defaultLibrarySources: number;
  readonly externalSources: number;
  readonly sourceTextCharacters: number;
  readonly evaluatedSourceTextCharacters: number;
  readonly overlaySourceTextCharacters: number;
  readonly projectSourceTextCharacters: number;
  readonly nodeModuleSourceTextCharacters: number;
  readonly declarationSourceTextCharacters: number;
  readonly defaultLibrarySourceTextCharacters: number;
  readonly externalSourceTextCharacters: number;
}

export type TypeSystemProgramSourceFileGroupKind =
  | 'overlay-source'
  | 'project-source'
  | 'node-module-package'
  | 'default-library'
  | 'external-declaration'
  | 'external-source';

export interface TypeSystemProgramSourceFileGroupStats {
  readonly groupKind: TypeSystemProgramSourceFileGroupKind;
  readonly groupKey: string;
  readonly sourceFiles: number;
  readonly sourceTextCharacters: number;
  readonly declarationSources: number;
  readonly evaluatedSources: number;
}

export interface TypeSystemProjectProfile {
  readonly totalMilliseconds: number;
  readonly phases: readonly TypeSystemProjectPhaseTiming[];
  readonly typeScript: TypeSystemTypeScriptEnvironment;
  readonly compilerOptions: TypeSystemProjectCompilerOptionsProfile;
  readonly hostSourceFileCache: TypeSystemCompilerHostSourceFileCacheStats;
  readonly programRootFiles: TypeSystemProgramSourceFileStats;
  readonly programSourceFiles: TypeSystemProgramSourceFileStats;
  readonly programRootFileGroups: readonly TypeSystemProgramSourceFileGroupStats[];
  readonly programSourceFileGroups: readonly TypeSystemProgramSourceFileGroupStats[];
}

export interface TypeSystemProjectCompilerOptionsProfile {
  readonly target: string | null;
  readonly module: string | null;
  readonly moduleResolution: string | null;
  readonly jsx: string | null;
  readonly allowJs: boolean | null;
  readonly checkJs: boolean | null;
  readonly skipLibCheck: boolean | null;
  readonly allowArbitraryExtensions: boolean | null;
  readonly experimentalDecorators: boolean | null;
  readonly hasBaseUrl: boolean;
  readonly pathMappingCount: number;
  readonly pathMappingTargetCount: number;
  readonly libraryFileCount: number;
}

export interface TypeSystemProgramNodeRemapStats {
  readonly requests: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly sameSourceHits: number;
  readonly spanHits: number;
  readonly sourceFileMisses: number;
  readonly spanMisses: number;
}

export interface TypeSystemProjectBuildOptions {
  /**
   * Additional Program-owned virtual TypeScript sources for Aurelia semantic representations.
   *
   * These are appended to the default semantic-runtime overlays and are checker roots, not ordinary TypeScript
   * diagnostic roots. Use this path when a later pass has enough semantic information to represent template,
   * controller, router, or plugin surfaces in TypeScript without growing a second checker setup path.
   */
  readonly overlaySources?: readonly TypeSystemOverlaySource[];
  /** Template imports name declarations from this checker, never additional module-discovery roots. */
  readonly templateImportBase?: TypeSystemProject;
  /** Only template-origin diagnostics and selected calls; no app-wide checker consumers. */
  readonly templateDiagnosticsOnly?: boolean;
  /** Prior checker project offered to TypeScript for supported structural Program reuse under a fresh input host. */
  readonly previousProject?: TypeSystemProject | null;
}

interface TypeSystemSourceFileIndexes {
  readonly byPath: Map<string, ts.SourceFile>;
  readonly byModuleKey: Map<string, ts.SourceFile>;
  readonly moduleKeyByPath: Map<string, string>;
}

/** Derived fingerprint of the exact evaluated TS/JS source view consumed by one TypeScript Program. */
export class TypeSystemEvaluatedSourceSnapshot {
  constructor(
    readonly evaluation: StaticProjectEvaluationResult,
    readonly revision: string,
    readonly sources: ReturnType<StaticProjectEvaluationResult['readEvaluatedSources']>,
  ) {}
}

export function typeSystemEvaluatedSourceSnapshot(
  evaluation: StaticProjectEvaluationResult,
): TypeSystemEvaluatedSourceSnapshot {
  const sources = evaluation.readEvaluatedSources()
    .filter((source) => isTypeSystemProgramRootSourceFile(source.sourceFile.fileName))
    .sort((left, right) =>
      normalizeModuleKey(left.moduleKey).localeCompare(normalizeModuleKey(right.moduleKey))
      || canonicalTypeSystemPath(left.sourceFile.fileName).localeCompare(
        canonicalTypeSystemPath(right.sourceFile.fileName),
      )
    );
  const revision = sourceTextContentRevision(JSON.stringify(sources.map((source) => ({
    moduleKey: normalizeModuleKey(source.moduleKey),
    fileName: canonicalTypeSystemPath(source.sourceFile.fileName),
    sourceTextRevision: sourceTextContentRevision(source.sourceFile.text),
  }))));
  return new TypeSystemEvaluatedSourceSnapshot(evaluation, revision, sources);
}

/** Current TypeScript Program/checker epoch for one booted project frame. */
export class TypeSystemProject {
  #admissionPaths?: AdmittedProgramSources;
  private readonly moduleExportsBySpecifier = new Map<string, ReadonlyMap<string, ts.Symbol> | null>();
  private readonly programNodeRemapCache = new WeakMap<ts.Node, ts.Node | null>();
  private readonly programNodeRemapSpanIndexesByPath = new Map<string, ReadonlyMap<string, ts.Node>>();
  private readonly evaluatedNodeRemapCache = new WeakMap<ts.Node, ts.Node | null>();
  private readonly evaluatedNodeRemapSpanIndexesByPath = new Map<string, ReadonlyMap<string, ts.Node>>();
  private programNodeRemapRequests = 0;
  private programNodeRemapCacheHits = 0;
  private programNodeRemapCacheMisses = 0;
  private programNodeRemapSameSourceHits = 0;
  private programNodeRemapSpanHits = 0;
  private programNodeRemapSourceFileMisses = 0;
  private programNodeRemapSpanMisses = 0;
  /** Evaluator-known admissions used only for checker source identity and source-role projection. */
  private readonly sourceAdmissionsByPath: ReadonlyMap<string, SourceFileAdmission>;
  /** Exact boot admissions used as the narrower authored mutation authority. */
  private readonly bootSourceAdmissionsByPath: ReadonlyMap<string, SourceFileAdmission>;

  constructor(
    /** Technical identity of the Program/checker objects retained by this project. */
    readonly epoch: TypeSystemProjectEpoch,
    /** Project frame whose evaluated source files anchor this checker epoch. */
    readonly project: ProjectBootFrame,
    /** Static evaluation whose source text and nodes are bridged into this Program epoch. */
    readonly evaluation: StaticProjectEvaluationResult,
    /** Semantic revision of the evaluated TS/JS source subset consumed by this Program. */
    readonly evaluatedSourceRevision: string,
    /** TypeScript Program for current project source and reachable dependencies. */
    readonly program: ts.Program,
    /** Checker owned by the current Program. */
    readonly checker: ts.TypeChecker,
    /** Diagnostics observed while reading or parsing the project's tsconfig, if any. */
    readonly configDiagnostics: readonly ts.Diagnostic[],
    /** Absolute tsconfig path that produced configDiagnostics, when one was present. */
    readonly configFilePath: string | null,
    /** Timing profile for this checker epoch. */
    readonly profile: TypeSystemProjectProfile,
    /** Ownership policy for checker-only source locations reached by this Program. */
    readonly programSources: TypeSystemProgramSourceCatalog,
    private readonly sourceFilesByModuleKey: ReadonlyMap<string, ts.SourceFile>,
    private readonly moduleKeysByPath: ReadonlyMap<string, string>,
    private readonly programSourceFilesByPath: ReadonlyMap<string, ts.SourceFile>,
    private readonly overlaySourcesByPath: ReadonlyMap<string, TypeSystemOverlaySource>,
    private readonly overlaySourcePaths: ReadonlySet<string>,
    private readonly diagnosticSourcePaths: ReadonlySet<string> | null,
    private readonly inputReadScope: SemanticRuntimeProjectInputReadScope,
    private readonly moduleResolver: ProjectModuleResolver,
    private readonly configuredCheckers: ReadonlyMap<ProjectCompilerConfiguration, TypeSystemProject> = new Map(),
    private readonly compilerConfigPath: string | null = null,
  ) {
    this.bootSourceAdmissionsByPath = typeSystemBootSourceAdmissionIndex(project);
    this.sourceAdmissionsByPath = typeSystemEvaluationSourceAdmissionIndex(project, evaluation);
    registerCheckerDeclarationSourceContext(
      checker,
      new CheckerDeclarationSourceContext(
        project.projectKey,
        programSources,
        overlaySourcePaths,
        this.sourceAdmissionsByPath,
        compilerConfigPath == null ? null : canonicalTypeSystemSourcePath(path.relative(project.rootDir, compilerConfigPath)),
      ),
    );
  }

  /** Return the checker owning a source or the component behind a generated overlay. */
  forSourceFile(fileName: string): TypeSystemProject {
    if (this.configuredCheckers.size === 0) return this;
    const owner = this.overlaySourcesByPath.get(canonicalTypeSystemPath(fileName))?.compilerContextFile ?? fileName;
    const config = this.project.compilerOptions.configurationForFile(owner);
    return config ? this.configuredCheckers.get(config) ?? this : this;
  }

  /** Programs whose global and compiler option diagnostics apply to the authored project. */
  diagnosticPrograms(): readonly TypeSystemProject[] {
    return this.configuredCheckers.size === 0 ? [this] : [...this.configuredCheckers.values()];
  }

  /** A retained Program's boot frame can predate the current, successfully rebased input scope. */
  hasCurrentInputScope(generation: SemanticRuntimeProjectInputGeneration): boolean {
    return this.inputReadScope.belongsTo(generation);
  }

  readRegisteredInputs(): readonly SemanticRuntimeProjectInputRead[] {
    return this.inputReadScope.readRegisteredInputs();
  }

  /** Reuse the checker only after proving the evaluated-source revision and the compiler host reads. */
  tryRebaseCurrentInputGeneration(
    inputGeneration: SemanticRuntimeProjectInputGeneration,
    snapshot: TypeSystemEvaluatedSourceSnapshot,
    validationScope: ComputationReadValidationScope,
  ): TypeSystemProject | null {
    if (snapshot.revision !== this.evaluatedSourceRevision) return null;
    if (!this.inputReadScope.tryRebaseCurrentInScope(inputGeneration, validationScope)) return null;
    if (snapshot.evaluation === this.evaluation) return this;

    // An HTML-only edit can rebuild the evaluator without changing the TypeScript text.
    // Keep the Program and checker, but give each checker a fresh view of the evaluator's
    // admissions and exact syntax nodes. Old app views must retain their own inverse maps.
    const sources = typeSystemSourceFileIndexes(snapshot.sources);
    const configured = new Map<ProjectCompilerConfiguration, TypeSystemProject>();
    const rebind = (owner: TypeSystemProject) => {
      const current = new TypeSystemProject(
        owner.epoch, owner.project, snapshot.evaluation, snapshot.revision,
        owner.program, owner.checker, owner.configDiagnostics, owner.configFilePath, owner.profile,
        owner.programSources, sources.byModuleKey, sources.moduleKeyByPath, owner.programSourceFilesByPath,
        owner.overlaySourcesByPath, owner.overlaySourcePaths, owner.diagnosticSourcePaths,
        owner.inputReadScope, owner.moduleResolver, configured, owner.compilerConfigPath,
      );
      // The exact Program and boot admissions survived; evaluator aliases need not have.
      if (owner.#admissionPaths) current.#admissionPaths = owner.#admissionPaths;
      return current;
    };
    for (const [config, owner] of this.configuredCheckers) configured.set(config, rebind(owner));
    return rebind(this);
  }

  /** Read an evaluator-owned source file by evaluator module key. */
  readEvaluatedSourceFileByModuleKey(moduleKey: string): ts.SourceFile | null {
    return this.sourceFilesByModuleKey.get(normalizeModuleKey(moduleKey)) ?? null;
  }

  /** Read the Program-owned source file associated with an evaluator module key. */
  readProgramSourceFileByModuleKey(moduleKey: string): ts.SourceFile | null {
    const evaluatedSourceFile = this.readEvaluatedSourceFileByModuleKey(moduleKey);
    return evaluatedSourceFile == null ? null : this.readProgramSourceFileForCarrier(evaluatedSourceFile);
  }

  /** Read one Program source by exact absolute host identity. */
  readProgramSourceFileByHostPath(fileName: string): ts.SourceFile | null {
    return this.programSourceFilesByPath.get(strictCanonicalHostPath(fileName, 'Program source')) ?? null;
  }

  /** Join the admitted paths to this exact Program once, in both directions. */
  readAdmittedProgramSources(sources: readonly SourceFileAdmission[]): AdmittedProgramSources {
    const own = sources === this.project.sourceFiles;
    if (own && this.#admissionPaths) return this.#admissionPaths;
    const byProjectPath = new Map<string, ts.SourceFile | null>();
    const byProgramPath = new Map<string, string>();
    for (const source of sources) {
      const file = this.readProgramSourceFileByProjectPath(source.path);
      byProjectPath.set(source.path, file);
      if (file != null) byProgramPath.set(normalizeTypeSystemSourceFileName(file.fileName), source.path);
    }
    // Never hand the mutable lookup behind strict project-path reads to a caller.
    const joined = Object.freeze({
      lookup: byProjectPath.get.bind(byProjectPath),
      byProgramPath: new ImmutableMapView(byProgramPath),
    });
    if (own) this.#admissionPaths = joined;
    return joined;
  }

  /** Read one Program source from an explicitly project-relative admission/query path. */
  readProgramSourceFileByProjectPath(projectPath: string): ts.SourceFile | null {
    const admitted = this.#admissionPaths?.lookup(projectPath);
    if (admitted !== undefined) return admitted;
    return this.readProgramSourceFileByHostPath(
      resolveStrictRelativePath(this.project.rootDir, projectPath, 'project-relative Program source'),
    );
  }

  /** Read one Program source from a workspace-relative or checker-canonical source-file address. */
  readProgramSourceFileForAddress(address: Pick<SourceFileAddress, 'path'>): ts.SourceFile | null {
    return this.readProgramSourceFileByHostPath(
      sourceFileAddressHostPath(this.project.workspaceRootDir, address),
    );
  }

  /** Read all semantic-runtime overlay sources admitted into this checker epoch. */
  readOverlaySources(): readonly TypeSystemOverlaySource[] {
    return [...this.overlaySourcesByPath.values()]
      .sort((left, right) => left.fileName.localeCompare(right.fileName));
  }

  /** Read overlay metadata by exact absolute generated-source host identity. */
  readOverlaySourceByHostPath(fileName: string): TypeSystemOverlaySource | null {
    return this.overlaySourcesByPath.get(strictCanonicalHostPath(fileName, 'overlay source')) ?? null;
  }

  /** Read the overlay source metadata for a Program SourceFile, when the file is synthetic. */
  readOverlaySourceForProgramSourceFile(sourceFile: ts.SourceFile): TypeSystemOverlaySource | null {
    return this.overlaySourcesByPath.get(canonicalTypeSystemPath(sourceFile.fileName)) ?? null;
  }

  /** Read a concrete type alias from a checker-owned overlay in this exact Program epoch. */
  readOverlayTypeAlias(
    originKey: string,
    aliasName: string,
  ): ts.Type | null {
    const overlay = [...this.overlaySourcesByPath.values()].find((source) =>
      source.originKey === originKey
    ) ?? null;
    const sourceFile = overlay == null ? null : this.readProgramSourceFileByHostPath(overlay.fileName);
    const declaration = sourceFile?.statements.find((statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) && statement.name.text === aliasName
    ) ?? null;
    return declaration == null ? null : this.checker.getTypeFromTypeNode(declaration.type);
  }

  /** Read the overlay segment covering a generated source position, when one was declared. */
  readOverlaySourceSegmentAt(
    fileName: string,
    position: number,
  ): TypeSystemOverlaySourceSegment | null {
    const source = this.readOverlaySourceByHostPath(fileName);
    return source == null ? null : typeSystemOverlaySegmentAt(source, position);
  }

  /** Classify a Program source file through boot admission first, then checker-owned dependency/source buckets. */
  readProgramSourceFileRoleByHostPath(fileName: string): SourceFileRole | null {
    const sourceFile = this.readProgramSourceFileByHostPath(fileName);
    if (sourceFile == null) {
      return null;
    }
    const normalized = canonicalTypeSystemPath(sourceFile.fileName);
    const admitted = this.sourceAdmissionsByPath.get(normalized) ?? null;
    if (admitted != null) {
      return admitted.role;
    }
    return typeSystemProgramSourceFileRole(
      sourceFile,
      this.project.authoredSources,
      this.overlaySourcePaths,
    );
  }

  /** Read project-root TS/JS sources selected by the tsconfig diagnostic policy. */
  readProjectDiagnosticProgramSourceFiles(): readonly ts.SourceFile[] {
    return [...this.programSourceFilesByPath.values()]
      .filter((sourceFile) => this.isProjectDiagnosticSourceFile(sourceFile))
      .sort((left, right) => left.fileName.localeCompare(right.fileName));
  }

  isProjectDiagnosticSourceFile(sourceFile: ts.SourceFile): boolean {
    const normalized = canonicalTypeSystemPath(sourceFile.fileName);
    return this.project.authoredSources.contains(normalized)
      && !this.overlaySourcePaths.has(normalized)
      && !normalized.includes('/node_modules/')
      && !isDefaultLibrarySourceFile(normalized)
      && isTypeSystemProgramRootSourceFile(normalized)
      && (this.diagnosticSourcePaths == null || this.diagnosticSourcePaths.has(normalized));
  }

  /** Read authored app source that this project owns and may safely edit. */
  readProjectEditableProgramSourceFiles(): readonly ts.SourceFile[] {
    return [...this.programSourceFilesByPath.values()]
      .filter((sourceFile) => this.isProjectEditableProgramSourceFileByHostPath(sourceFile.fileName))
      .sort((left, right) => left.fileName.localeCompare(right.fileName));
  }

  /** Whether one Program source is an exact boot-owned authored AppSource and therefore a safe mutation target. */
  isProjectEditableProgramSourceFileByHostPath(fileName: string): boolean {
    const sourceFile = this.readProgramSourceFileByHostPath(fileName);
    if (sourceFile == null) {
      return false;
    }
    const normalized = canonicalTypeSystemPath(sourceFile.fileName);
    return !this.overlaySourcePaths.has(normalized)
      && this.project.authoredSources.contains(sourceFile.fileName)
      && this.bootSourceAdmissionsByPath.get(normalized)?.role === SourceFileRole.AppSource;
  }

  /** Read one Program source only when exact boot ownership makes it a safe mutation target. */
  readProjectEditableProgramSourceFileByHostPath(fileName: string): ts.SourceFile | null {
    const sourceFile = this.readProgramSourceFileByHostPath(fileName);
    return sourceFile != null && this.isProjectEditableProgramSourceFileByHostPath(sourceFile.fileName)
      ? sourceFile
      : null;
  }

  /**
   * Read the Program-owned counterpart of an evaluator/source-discovery node.
   *
   * TypeScript checker APIs expect nodes from the Program epoch. Static evaluation may hold a parsed source node with
   * the same file/span but a different AST identity, so checker-facing code should remap through this method before
   * calling `getTypeAtLocation`, `getSymbolAtLocation`, or related APIs.
   */
  readProgramNode<TNode extends ts.Node>(node: TNode): TNode | null {
    this.programNodeRemapRequests += 1;
    if (this.programNodeRemapCache.has(node)) {
      this.programNodeRemapCacheHits += 1;
      return this.programNodeRemapCache.get(node) as TNode | null;
    }
    this.programNodeRemapCacheMisses += 1;
    const sourceFile = node.getSourceFile();
    const programSourceFile = this.readProgramSourceFileForCarrier(sourceFile);
    if (programSourceFile == null) {
      this.programNodeRemapSourceFileMisses += 1;
      this.programNodeRemapCache.set(node, null);
      return null;
    }
    if (programSourceFile === sourceFile) {
      this.programNodeRemapSameSourceHits += 1;
      this.programNodeRemapCache.set(node, node);
      return node;
    }
    const match = this.readProgramNodeBySpan(programSourceFile, node);
    if (match == null) {
      this.programNodeRemapSpanMisses += 1;
    } else {
      this.programNodeRemapSpanHits += 1;
    }
    this.programNodeRemapCache.set(node, match);
    return match;
  }

  /**
   * Read the evaluator-owned counterpart of a Program/source-discovery node.
   *
   * Checker-backed recognition walks Program-owned carriers, while candidate-local evaluation products must retain
   * nodes from the evaluator epoch. This is the inverse of `readProgramNode`: it crosses that boundary by exact
   * file/kind/span identity and refuses Program-only dependencies and overlays that have no evaluator counterpart.
   */
  readEvaluatedNode<TNode extends ts.Node>(node: TNode): TNode | null {
    if (this.evaluatedNodeRemapCache.has(node)) {
      return this.evaluatedNodeRemapCache.get(node) as TNode | null;
    }
    const sourceFile = node.getSourceFile();
    const moduleKey = this.readModuleKeyForSourceFile(sourceFile);
    const evaluatedSourceFile = moduleKey == null
      ? null
      : this.readEvaluatedSourceFileByModuleKey(moduleKey);
    if (evaluatedSourceFile == null) {
      this.evaluatedNodeRemapCache.set(node, null);
      return null;
    }
    if (evaluatedSourceFile === sourceFile) {
      this.evaluatedNodeRemapCache.set(node, node);
      return node;
    }
    const match = this.readEvaluatedNodeSpanIndex(evaluatedSourceFile)
      .get(typeSystemProgramNodeSpanKey(node)) as TNode | undefined ?? null;
    this.evaluatedNodeRemapCache.set(node, match);
    return match;
  }

  /** Read a Program-owned expression counterpart and reject impossible span matches explicitly. */
  readProgramExpression<TExpression extends ts.Expression>(expression: TExpression): TExpression | null {
    const node = this.readProgramNode(expression);
    return node != null && ts.isExpression(node) ? node : null;
  }

  /** Read a Program-owned declaration counterpart and reject impossible span matches explicitly. */
  readProgramDeclaration<TDeclaration extends ts.Declaration>(declaration: TDeclaration): TDeclaration | null {
    return this.readProgramNode(declaration);
  }

  /** Read a TypeChecker type only after remapping an evaluator/source-discovery node into this Program epoch. */
  readProgramTypeAtLocation(node: ts.Node): ts.Type | null {
    const checkerNode = this.readProgramNode(node);
    return checkerNode == null ? null : this.checker.getTypeAtLocation(checkerNode);
  }

  /** Read a TypeChecker type node only after remapping it into this Program epoch. */
  readProgramTypeFromTypeNode(node: ts.TypeNode): ts.Type | null {
    const checkerNode = this.readProgramNode(node);
    return checkerNode == null || !ts.isTypeNode(checkerNode)
      ? null
      : this.checker.getTypeFromTypeNode(checkerNode);
  }

  /** Read a TypeChecker symbol only after remapping an evaluator/source-discovery node into this Program epoch. */
  readProgramSymbolAtLocation(node: ts.Node): ts.Symbol | null {
    const checkerNode = this.readProgramNode(node);
    return checkerNode == null ? null : this.checker.getSymbolAtLocation(checkerNode) ?? null;
  }

  /** Resolve one call-like expression only after remapping it into this Program epoch. */
  readProgramResolvedSignature(
    node: ts.CallLikeExpression,
    candidatesOutArray?: ts.Signature[],
    argumentCount?: number,
  ): ts.Signature | null {
    const checkerNode = this.readProgramNode(node);
    return checkerNode == null || !ts.isCallLikeExpression(checkerNode)
      ? null
      : this.checker.getResolvedSignature(checkerNode, candidatesOutArray, argumentCount) ?? null;
  }

  /** Read an alias-resolved TypeChecker symbol from a Program-remapped value site. */
  readProgramAliasedSymbolAtLocation(node: ts.Node): ts.Symbol | null {
    const symbol = this.readProgramSymbolAtLocation(node);
    return symbol == null ? null : this.resolveAliasedSymbol(symbol);
  }

  /** Read TypeScript's complete related-member relation in this exact Program epoch. */
  readProgramRelatedMemberFamilyByHostPath(
    fileName: string,
    start: number,
    end: number,
    newName?: string,
  ): TypeSystemRelatedMemberFamilyRead {
    const sourceFile = this.readProgramSourceFileByHostPath(fileName);
    if (sourceFile == null) {
      return {
        state: TypeSystemRelatedMemberFamilyReadState.TargetUnavailable,
        reason: `TypeScript Program source is unavailable for ${fileName}.`,
        family: null,
      };
    }
    return readTypeSystemRelatedMemberFamily({
      program: this.program,
      sourceFile,
      start,
      end,
      ...(newName != null ? { newName } : {}),
      editableSourceFiles: this.readProjectEditableProgramSourceFiles(),
      sourceFileRole: (hostPath) => this.readProgramSourceFileRoleByHostPath(hostPath),
    });
  }

  /** Read a symbol's value type at a Program-remapped location. */
  readProgramTypeOfSymbolAtLocation(
    symbol: ts.Symbol,
    location: ts.Node,
  ): ts.Type | null {
    const checkerLocation = this.readProgramNode(location);
    return checkerLocation == null ? null : this.checker.getTypeOfSymbolAtLocation(symbol, checkerLocation);
  }

  readProgramNodeRemapStats(): TypeSystemProgramNodeRemapStats {
    return {
      requests: this.programNodeRemapRequests,
      cacheHits: this.programNodeRemapCacheHits,
      cacheMisses: this.programNodeRemapCacheMisses,
      sameSourceHits: this.programNodeRemapSameSourceHits,
      spanHits: this.programNodeRemapSpanHits,
      sourceFileMisses: this.programNodeRemapSourceFileMisses,
      spanMisses: this.programNodeRemapSpanMisses,
    };
  }

  private readProgramNodeBySpan<TNode extends ts.Node>(
    programSourceFile: ts.SourceFile,
    sourceNode: TNode,
  ): TNode | null {
    return this.readProgramNodeSpanIndex(programSourceFile).get(typeSystemProgramNodeSpanKey(sourceNode)) as TNode | undefined ?? null;
  }

  private readProgramNodeSpanIndex(
    programSourceFile: ts.SourceFile,
  ): ReadonlyMap<string, ts.Node> {
    const sourcePath = canonicalTypeSystemPath(programSourceFile.fileName);
    const cached = this.programNodeRemapSpanIndexesByPath.get(sourcePath);
    if (cached != null) {
      return cached;
    }
    const index = typeSystemProgramNodeSpanIndex(programSourceFile);
    this.programNodeRemapSpanIndexesByPath.set(sourcePath, index);
    return index;
  }

  private readEvaluatedNodeSpanIndex(
    evaluatedSourceFile: ts.SourceFile,
  ): ReadonlyMap<string, ts.Node> {
    const sourcePath = canonicalTypeSystemPath(evaluatedSourceFile.fileName);
    const cached = this.evaluatedNodeRemapSpanIndexesByPath.get(sourcePath);
    if (cached != null) {
      return cached;
    }
    const index = typeSystemProgramNodeSpanIndex(evaluatedSourceFile);
    this.evaluatedNodeRemapSpanIndexesByPath.set(sourcePath, index);
    return index;
  }

  /**
   * Read the Program counterpart for an AST carrier without weakening the strict public host-path API.
   * Evaluator-only virtual SourceFiles have logical non-host names and deliberately have no Program counterpart.
   */
  private readProgramSourceFileForCarrier(sourceFile: ts.SourceFile): ts.SourceFile | null {
    return path.isAbsolute(sourceFile.fileName)
      ? this.readProgramSourceFileByHostPath(sourceFile.fileName)
      : null;
  }

  /** Read the evaluator module key that owns a TypeChecker source file, when it is in the evaluated project graph. */
  readModuleKeyForSourceFile(sourceFile: ts.SourceFile): string | null {
    const normalized = canonicalTypeSystemPath(sourceFile.fileName);
    return this.moduleKeysByPath.get(normalized) ?? null;
  }

  /**
   * Read the runtime instance/value type for a resource target node.
   *
   * Class declarations and class references produce the instance type because Aurelia resource metadata targets the
   * runtime view-model/controller instance. Non-constructable targets fall back to the checker type at the site.
   */
  readRuntimeTargetType(node: ts.Node): ts.Type | null {
    const checkerNode = this.readProgramNode(node);
    if (checkerNode == null) {
      return null;
    }
    const declaration = classDeclarationForTarget(this.checker, checkerNode);
    if (declaration != null) {
      const declared = declaredClassInstanceType(this.checker, declaration);
      if (declared != null) {
        return declared;
      }
    }

    const type = this.checker.getTypeAtLocation(checkerNode);
    const constructed = constructedReturnType(this.checker, type);
    return constructed ?? type ?? null;
  }

  /** Read the runtime instance/value type for an exported framework target, such as runtime-html `If`. */
  readRuntimeTargetTypeForExport(
    moduleSpecifier: string,
    exportName: string,
  ): ts.Type | null {
    const symbol = this.readProgramExportedSymbol(moduleSpecifier, exportName);
    if (symbol == null) {
      return null;
    }

    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? null;
    if (declaration != null && (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration))) {
      const declared = declaredClassInstanceType(this.checker, declaration);
      if (declared != null) {
        return declared;
      }
    }

    const valueDeclaration = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? null;
    const valueType = valueDeclaration == null
      ? null
      : this.checker.getTypeOfSymbolAtLocation(symbol, valueDeclaration);
    return valueType == null ? null : constructedReturnType(this.checker, valueType) ?? valueType;
  }

  /** Resolve the concrete syntax, including re-exports and import/require conditions, not a checker symbol. */
  readImportPackageEdge(specifier: ts.StringLiteralLike): ProjectPackageEdge;
  readImportPackageEdge(specifier: ts.StringLiteralLike, select: ProjectPackageSelector): ProjectPackageEdge | null;
  readImportPackageEdge(specifier: ts.StringLiteralLike, select?: ProjectPackageSelector): ProjectPackageEdge | null {
    const source = specifier.getSourceFile();
    const owner = this.forSourceFile(path.resolve(this.project.rootDir, source.fileName));
    const literal = owner.readProgramNode(specifier);
    // Tooling files can be outside the Program. Never substitute the first package copy's syntax when
    // TypeScript redirects a declaration in a second installation to the same package ID.
    return owner.moduleResolver.resolveImportPackageEdge(
      literal != null && literal.text === specifier.text
        && canonicalTypeSystemPath(literal.getSourceFile().fileName) === canonicalTypeSystemPath(source.fileName)
        ? literal : specifier,
      select,
    );
  }

  /** Probe an explicit importer where no concrete syntax is available. Not evidence of an actual import. */
  readPackageEdge(importer: string, specifier: string, mode?: ts.ResolutionMode): ProjectPackageEdge;
  readPackageEdge(
    importer: string, specifier: string, mode: ts.ResolutionMode, select: ProjectPackageSelector,
  ): ProjectPackageEdge | null;
  readPackageEdge(
    importer: string, specifier: string, mode?: ts.ResolutionMode, select?: ProjectPackageSelector,
  ): ProjectPackageEdge | null {
    const fileName = path.resolve(this.project.rootDir, importer);
    const resolver = this.forSourceFile(fileName).moduleResolver;
    return resolver.resolvePackageEdge(
      fileName, specifier, mode ?? resolver.getImpliedNodeFormatForFile(fileName), select,
    );
  }

  /** Follow an installed implementation's own package dependency, isolated from consumer-only TS aliases. */
  readImplementationPackageEdge(
    importer: string, specifier: string, mode?: ts.ResolutionMode, dedupeRoot?: string,
  ): ProjectPackageEdge {
    return this.moduleResolver.resolveImplementationPackageEdge(importer, specifier, mode, dedupeRoot);
  }

  disagreesWithBareImport(
    edge: Pick<ProjectPackageEdge, 'importer' | 'specifier' | 'mode' | 'runtimeFile'>,
  ): boolean {
    return this.moduleResolver.disagreesWithBareImport(edge);
  }

  /** Resolve a package export visible from the project-root module context into its canonical symbol. */
  readProgramExportedSymbol(
    moduleSpecifier: string,
    exportName: string,
  ): ts.Symbol | null {
    const exports = this.readModuleExports(moduleSpecifier);
    const symbol = exports?.get(exportName) ?? null;
    return symbol == null ? null : this.resolveAliasedSymbol(symbol);
  }

  /**
   * Read the constructor prototype chain for a class declaration in the same order as Aurelia's
   * `getPrototypeChain(Type)`: the concrete class first, then its base classes.
   */
  readClassPrototypeChain(
    declaration: ts.ClassLikeDeclarationBase,
  ): readonly ts.ClassLikeDeclarationBase[] {
    const chain: ts.ClassLikeDeclarationBase[] = [declaration];
    const seen = new Set<string>([classDeclarationKey(declaration)]);
    let current: ts.ClassLikeDeclarationBase | null = declaration;
    while ((current = this.readBaseClassDeclaration(current)) != null) {
      const key = classDeclarationKey(current);
      if (seen.has(key)) {
        break;
      }
      seen.add(key);
      chain.push(current);
    }
    return chain;
  }

  private readModuleExports(moduleSpecifier: string): ReadonlyMap<string, ts.Symbol> | null {
    if (this.moduleExportsBySpecifier.has(moduleSpecifier)) {
      return this.moduleExportsBySpecifier.get(moduleSpecifier)!;
    }

    const sourceFile = this.resolveModuleSourceFile(moduleSpecifier);
    const moduleSymbol = sourceFile == null ? null : this.checker.getSymbolAtLocation(sourceFile) ?? null;
    const exports = moduleSymbol == null
      ? null
      : new Map(this.checker.getExportsOfModule(moduleSymbol).map((symbol) => [symbol.getName(), symbol] as const));
    this.moduleExportsBySpecifier.set(moduleSpecifier, exports);
    return exports;
  }

  private resolveModuleSourceFile(moduleSpecifier: string): ts.SourceFile | null {
    const containingFile = path.join(this.project.rootDir, '.semantic-runtime', 'framework-type-probe.ts');
    const resolutionMode = this.moduleResolver.getImpliedNodeFormatForFile(containingFile);
    const resolved = this.moduleResolver.resolveModuleName(
      moduleSpecifier,
      containingFile,
      undefined,
      resolutionMode,
    ).resolvedModule?.resolvedFileName ?? null;
    return resolved == null ? null : this.program.getSourceFile(resolved) ?? null;
  }

  private resolveAliasedSymbol(symbol: ts.Symbol): ts.Symbol {
    return (symbol.flags & ts.SymbolFlags.Alias) === 0
      ? symbol
      : this.checker.getAliasedSymbol(symbol);
  }

  private readBaseClassDeclaration(
    declaration: ts.ClassLikeDeclarationBase,
  ): ts.ClassLikeDeclarationBase | null {
    const heritageClause = declaration.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword) ?? null;
    const expression = heritageClause?.types[0]?.expression ?? null;
    if (expression == null) {
      return null;
    }

    const checkerExpression = this.readProgramNode(expression);
    if (checkerExpression == null) {
      return null;
    }
    const symbol = this.checker.getSymbolAtLocation(checkerExpression) ?? null;
    const resolved = symbol == null ? null : this.resolveAliasedSymbol(symbol);
    const declarations = resolved?.declarations ?? (resolved?.valueDeclaration == null ? [] : [resolved.valueDeclaration]);
    for (const candidate of declarations) {
      const classDeclaration = classDeclarationFromDeclaration(candidate);
      if (classDeclaration != null) {
        return classDeclaration;
      }
    }
    return null;
  }
}

/** Builds the TypeChecker epoch shared by resource, template, and inquiry passes. */
export class TypeSystemProjectBuilder {
  constructor(private readonly programSources: TypeSystemProgramSourceCatalog) {}

  build(
    project: ProjectBootFrame,
    evaluation: StaticProjectEvaluationResult,
    buildOptions: TypeSystemProjectBuildOptions = {},
  ): TypeSystemProject {
    const inputs = project.inputGeneration.createReadScope('type-system-project');
    const checkers = new Map<ProjectCompilerConfiguration, TypeSystemProject>();
    const snapshot = typeSystemEvaluatedSourceSnapshot(evaluation);
    // Only this private template reader can forgo an aggregate and the other configurations.
    // The full base already selected each owner. Keep its entire ambient scope, not an import slice.
    const overlays = buildOptions.overlaySources;
    if (buildOptions.templateDiagnosticsOnly && buildOptions.templateImportBase && overlays?.length
      && project.compilerOptions.participatingConfigurations.size > 1) {
      const first = overlays[0]?.compilerContextFile;
      const owner = first == null ? null : project.compilerOptions.configurationForFile(first);
      if (owner && project.compilerOptions.participatingConfigurations.has(owner)
        && overlays.every(source => source.declarationImportsOnly && source.compilerContextFile != null
          && project.compilerOptions.configurationForFile(source.compilerContextFile) === owner)) {
        return this.buildConfigured(project, snapshot, buildOptions, owner, inputs, checkers);
      }
    }
    const primary = this.buildConfigured(project, snapshot, buildOptions, null, inputs, checkers);
    const configurations = project.compilerOptions.participatingConfigurations;
    if (configurations.size > 1) {
      // The aggregate is still available for app-wide operations. Each configured checker owns
      // its own roots and ambient scope, and contributes to the same validated input generation.
      for (const config of configurations) {
        checkers.set(config, this.buildConfigured(project, snapshot, buildOptions, config, inputs, checkers));
      }
    }
    return primary;
  }

  private buildConfigured(
    project: ProjectBootFrame,
    evaluatedSourceSnapshot: TypeSystemEvaluatedSourceSnapshot,
    buildOptions: TypeSystemProjectBuildOptions,
    config: ProjectCompilerConfiguration | null,
    inputReadScope: SemanticRuntimeProjectInputReadScope,
    configuredCheckers: ReadonlyMap<ProjectCompilerConfiguration, TypeSystemProject>,
  ): TypeSystemProject {
    const options = config?.options ?? project.compilerOptions.options;
    const started = performance.now();
    const hostSourceFileCacheBefore = sharedCompilerHostSourceFileCache.snapshot();
    const phases: TypeSystemProjectPhaseTiming[] = [];
    const evaluatedSources = measureTypeSystemProjectPhase(
      phases,
      'evaluated-source-index',
      () => evaluatedSourceSnapshot.sources,
      (sources) => sources.length,
    );
    const sourceFiles = typeSystemSourceFileIndexes(evaluatedSources);
    const evaluatedSourcePaths = normalizedTypeSystemPathSet(sourceFiles.byPath.keys());

    const projectOptions = measureTypeSystemProjectPhase(phases, 'project-options', () =>
      typeSystemProjectOptions(project)
    );
    const overlaySources = typeSystemProjectOverlaySources(projectOptions.overlaySources, buildOptions.overlaySources);
    const overlaySourcesByPath = measureTypeSystemProjectPhase(
      phases,
      'overlay-source-index',
      () => typeSystemOverlaySourceIndex(overlaySources),
      (index) => index.size,
    );
    const overlaySourcePaths = normalizedTypeSystemPathSet(overlaySourcesByPath.keys());

    const moduleResolver = createTypeSystemModuleResolver(project, options, inputReadScope, overlaySourcesByPath);
    const templateImports = templateImportFiles(
      buildOptions.templateImportBase, config, options,
      buildOptions.templateDiagnosticsOnly && buildOptions.overlaySources?.length
        && buildOptions.overlaySources.every(file => file.declarationImportsOnly)
        ? sourceFiles.byPath
        : undefined,
    );
    const host = measureTypeSystemProjectPhase(
      phases,
      'compiler-host',
      () => createTypeSystemCompilerHost(
        options,
        sourceFiles.byPath,
        overlaySourcesByPath,
        project.rootDir,
        inputReadScope,
        moduleResolver,
        templateImports,
      ),
      () => sourceFiles.byPath.size + overlaySourcesByPath.size,
    );

    const rootNames = typeSystemProgramRootNames(
      project,
      config == null ? evaluatedSources : [],
      config?.rootFileNames ?? projectOptions.configRootFileNames,
      config == null ? overlaySources : overlaySources.filter(file => {
        const owner = file.compilerContextFile;
        return owner == null || project.compilerOptions.configurationForFile(owner) === config;
      }),
    );
    // Only the private template checker on a single compiler configuration can use this proof.
    const base = buildOptions.templateImportBase;
    const templateBase = config == null && base && buildOptions.templateDiagnosticsOnly
      && !buildOptions.previousProject && buildOptions.overlaySources?.length
      && buildOptions.overlaySources.every(source => source.declarationImportsOnly)
      && base.hasCurrentInputScope(project.inputGeneration) && base.project.rootDir === project.rootDir
      && base.project.compilerOptions.configuredProjects.length <= 1
      && project.compilerOptions.configuredProjects.length <= 1
      && base.project.compilerOptions.revision === project.compilerOptions.revision
      && isDeepStrictEqual(base.program.getCompilerOptions(), options)
      ? base
      : null;
    const layout = templateBase ? overlaySources.map(source => [
      source.fileName, source.compilerContextFile, source.scriptKind, source.declarationImportsOnly,
    ] as const) : [];
    const previousProgram = templateBase
      ? previousTemplateProgram(templateBase, project.inputGeneration, evaluatedSourceSnapshot.revision,
        layout, rootNames, inputReadScope, host)
      : config == null
        ? reusablePreviousProgram(project, buildOptions.previousProject ?? null)
        : undefined;
    const program = measureTypeSystemProjectPhase(
      phases,
      'program',
      () => ts.createProgram(rootNames, options, host, previousProgram),
      (created) => created.getSourceFiles().length,
    );
    const checker = measureTypeSystemProjectPhase(phases, 'checker', () =>
      program.getTypeChecker()
    );
    const programSourceFiles = program.getSourceFiles();
    const programSourceFilesByPath = typeSystemProgramSourceFileIndex(programSourceFiles);
    const programRootFiles = typeSystemRootFileStats(
      rootNames,
      project.authoredSources,
      evaluatedSourcePaths,
      overlaySourcePaths,
      programSourceFilesByPath,
    );
    const programRootFileGroups = typeSystemRootFileGroups(
      rootNames,
      project.authoredSources,
      evaluatedSourcePaths,
      overlaySourcePaths,
      programSourceFilesByPath,
    );
    const result = new TypeSystemProject(
      typeSystemProjectEpochForChecker(checker),
      project,
      evaluatedSourceSnapshot.evaluation,
      evaluatedSourceSnapshot.revision,
      program,
      checker,
      projectOptions.configDiagnostics,
      config?.configFilePath ?? projectOptions.configFilePath,
      {
        totalMilliseconds: performance.now() - started,
        phases,
        typeScript: readTypeSystemTypeScriptEnvironment(project.rootDir, project.workspaceRootDir, inputReadScope.host),
        compilerOptions: typeSystemProjectCompilerOptionsProfile(options),
        hostSourceFileCache: diffCompilerHostSourceFileCacheStats(
          sharedCompilerHostSourceFileCache.snapshot(),
          hostSourceFileCacheBefore,
        ),
        programRootFiles,
        programSourceFiles: typeSystemProgramSourceFileStats(
          programSourceFiles,
          project.authoredSources,
          evaluatedSourcePaths,
          overlaySourcePaths,
        ),
        programRootFileGroups,
        programSourceFileGroups: typeSystemProgramSourceFileGroups(
          programSourceFiles,
          project.authoredSources,
          evaluatedSourcePaths,
          overlaySourcePaths,
        ),
      },
      this.programSources,
      sourceFiles.byModuleKey,
      sourceFiles.moduleKeyByPath,
      programSourceFilesByPath,
      overlaySourcesByPath,
      overlaySourcePaths,
      typeSystemDiagnosticSourcePaths(projectOptions.configRootFileNames),
      inputReadScope,
      moduleResolver,
      configuredCheckers,
      config?.configFilePath ?? null,
    );
    if (templateBase) {
      // One structural hint per live base. Never read its checker answers or mappings.
      templateProgramHints.set(templateBase.program, {
        program, inputs: inputReadScope, resolver: moduleResolver, revision: evaluatedSourceSnapshot.revision, layout,
      });
    }
    return result;
  }
}

type TemplateProgramLayout = readonly (readonly [
  string, TypeSystemOverlaySource['compilerContextFile'], TypeSystemOverlaySource['scriptKind'],
  TypeSystemOverlaySource['declarationImportsOnly'],
])[];

const templateProgramHints = new WeakMap<ts.Program, {
  readonly program: ts.Program;
  readonly inputs: SemanticRuntimeProjectInputReadScope;
  readonly resolver: ProjectModuleResolver;
  readonly revision: string;
  readonly layout: TemplateProgramLayout;
}>();

function previousTemplateProgram(
  base: TypeSystemProject,
  generation: SemanticRuntimeProjectInputGeneration,
  revision: string,
  layout: TemplateProgramLayout,
  rootNames: readonly string[],
  inputs: SemanticRuntimeProjectInputReadScope,
  host: ts.CompilerHost,
): ts.Program | undefined {
  const hint = templateProgramHints.get(base.program);
  if (!hint || hint.revision !== revision || !isDeepStrictEqual(hint.layout, layout)
    || !isDeepStrictEqual(hint.program.getRootFileNames(), rootNames)) return undefined;

  // A linked entry establishes its owner for subsequent #imports and self references. A prior
  // resolution inside TS does not replay that registration on this build's fresh resolver.
  if (hint.resolver.readSourceLinks().length) return undefined;

  // A prior overlay may have host observations the base never made, including negative package probes.
  // Read its scope now (checker queries can add reads). Transfer only the current base's actual witnesses.
  const available = new Map(base.readRegisteredInputs().map(read => [read.readKey, read]));
  const covered: SemanticRuntimeProjectInputRead[] = [];
  for (const before of hint.inputs.readRegisteredInputs()) {
    const current = available.get(before.readKey);
    if (!current || current.kind !== before.kind || current.observedRevision !== before.observedRevision
      || !isDeepStrictEqual(current.value, before.value)) return undefined;
    covered.push(current);
  }
  generation.requireCurrent();
  for (const read of covered) {
    inputs.observe(read);
    generation.observeScopedRead(read);
  }
  // TS still requests each source, checks changed imports and creates a new checker. Keep the
  // separate library invalidation hook and the fresh resolver for everything TS asks for.
  host.hasInvalidatedResolutions = resolutionsCovered;
  return hint.program;
}

function resolutionsCovered(): boolean {
  return false;
}

function reusablePreviousProgram(
  project: ProjectBootFrame,
  previousProject: TypeSystemProject | null,
): ts.Program | undefined {
  if (previousProject == null) {
    return undefined;
  }
  if (previousProject.project.projectKey !== project.projectKey) {
    throw new Error(
      `TypeScript Program reuse cannot cross logical projects: ${previousProject.project.projectKey} -> `
      + `${project.projectKey}.`,
    );
  }
  return previousProject.program;
}

function typeSystemProgramSourceFileIndex(sourceFiles: readonly ts.SourceFile[]): ReadonlyMap<string, ts.SourceFile> {
  const byPath = new Map<string, ts.SourceFile>();
  for (const sourceFile of sourceFiles) {
    byPath.set(canonicalTypeSystemPath(sourceFile.fileName), sourceFile);
  }
  return byPath;
}

function typeSystemProjectOverlaySources(
  defaultOverlaySources: readonly TypeSystemOverlaySource[],
  additionalOverlaySources: readonly TypeSystemOverlaySource[] | undefined,
): readonly TypeSystemOverlaySource[] {
  const sources: TypeSystemOverlaySource[] = [];
  const byPath = new Map<string, TypeSystemOverlaySource>();
  const byOriginKey = new Map<string, TypeSystemOverlaySource>();
  for (const source of [...defaultOverlaySources, ...(additionalOverlaySources ?? [])]) {
    const pathKey = canonicalTypeSystemPath(source.fileName);
    const samePath = byPath.get(pathKey) ?? null;
    const sameOrigin = byOriginKey.get(source.originKey) ?? null;
    if (
      samePath != null
      && samePath === sameOrigin
      && sameTypeSystemOverlaySource(samePath, source)
    ) {
      continue;
    }
    if (samePath != null) {
      throw new Error(
        `Type-system overlay path ${source.fileName} has conflicting origins or generated content.`,
      );
    }
    if (sameOrigin != null) {
      throw new Error(
        `Type-system overlay origin ${source.originKey} maps to both ${sameOrigin.fileName} and ${source.fileName}.`,
      );
    }
    byPath.set(pathKey, source);
    byOriginKey.set(source.originKey, source);
    sources.push(source);
  }
  return sources;
}

function sameTypeSystemOverlaySource(
  left: TypeSystemOverlaySource,
  right: TypeSystemOverlaySource,
): boolean {
  return left.kind === right.kind
    && left.text === right.text
    && left.scriptKind === right.scriptKind
    && left.diagnosticPolicy === right.diagnosticPolicy
    && left.originKey === right.originKey
    && left.compilerContextFile === right.compilerContextFile
    && left.declarationImportsOnly === right.declarationImportsOnly
    && left.segments.length === right.segments.length
    && left.segments.every((segment, index) => {
      const candidate = right.segments[index]!;
      return segment.role === candidate.role
        && segment.generatedStart === candidate.generatedStart
        && segment.generatedEnd === candidate.generatedEnd
        && segment.semanticProductHandle === candidate.semanticProductHandle
        && segment.sourceAddressHandle === candidate.sourceAddressHandle
        && segment.sourceStart === candidate.sourceStart
        && segment.sourceEnd === candidate.sourceEnd
        && segment.label === candidate.label;
    });
}

function typeSystemOverlaySourceIndex(
  sources: readonly TypeSystemOverlaySource[],
): ReadonlyMap<string, TypeSystemOverlaySource> {
  return new Map(sources.map((source) => [canonicalTypeSystemPath(source.fileName), source] as const));
}

function typeSystemProjectCompilerOptionsProfile(
  options: ts.CompilerOptions,
): TypeSystemProjectCompilerOptionsProfile {
  return {
    target: enumName(ts.ScriptTarget, options.target),
    module: enumName(ts.ModuleKind, options.module),
    moduleResolution: enumName(ts.ModuleResolutionKind, options.moduleResolution),
    jsx: enumName(ts.JsxEmit, options.jsx),
    allowJs: booleanOption(options.allowJs),
    checkJs: booleanOption(options.checkJs),
    skipLibCheck: booleanOption(options.skipLibCheck),
    allowArbitraryExtensions: booleanOption(options.allowArbitraryExtensions),
    experimentalDecorators: booleanOption(options.experimentalDecorators),
    hasBaseUrl: options.baseUrl != null,
    pathMappingCount: Object.keys(options.paths ?? {}).length,
    pathMappingTargetCount: Object.values(options.paths ?? {})
      .reduce((total, targets) => total + targets.length, 0),
    libraryFileCount: options.lib?.length ?? 0,
  };
}

function booleanOption(value: boolean | undefined): boolean | null {
  return value == null ? null : value;
}

function enumName(
  enumType: Record<string, string | number>,
  value: number | undefined,
): string | null {
  if (value == null) {
    return null;
  }
  const label = enumType[value];
  return typeof label === 'string' ? label : String(value);
}

function typeSystemProgramNodeSpanIndex(
  root: ts.SourceFile,
): ReadonlyMap<string, ts.Node> {
  const index = new Map<string, ts.Node>();
  const visit = (node: ts.Node): void => {
    index.set(typeSystemProgramNodeSpanKey(node), node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return index;
}

function typeSystemProgramNodeSpanKey(
  node: ts.Node,
): string {
  return `${node.kind}:${node.pos}:${node.end}`;
}

function typeSystemSourceFileIndexes(
  evaluatedSources: ReturnType<StaticProjectEvaluationResult['readEvaluatedSources']>,
): TypeSystemSourceFileIndexes {
  const byPath = new Map<string, ts.SourceFile>();
  const byModuleKey = new Map<string, ts.SourceFile>();
  const moduleKeyByPath = new Map<string, string>();
  for (const source of evaluatedSources) {
    if (!isTypeSystemProgramRootSourceFile(source.sourceFile.fileName)) {
      continue;
    }
    const normalizedPath = canonicalTypeSystemPath(source.sourceFile.fileName);
    const normalizedModuleKey = normalizeModuleKey(source.moduleKey);
    byPath.set(normalizedPath, source.sourceFile);
    byModuleKey.set(normalizedModuleKey, source.sourceFile);
    moduleKeyByPath.set(normalizedPath, normalizedModuleKey);
  }
  return { byPath, byModuleKey, moduleKeyByPath };
}

function typeSystemProgramSourceFileStats(
  sourceFiles: readonly ts.SourceFile[],
  authoredSources: AuthoredSourceBoundary,
  evaluatedSourcePaths: ReadonlySet<string>,
  overlaySourcePaths: ReadonlySet<string>,
): TypeSystemProgramSourceFileStats {
  let evaluatedSources = 0;
  let overlaySources = 0;
  let projectSources = 0;
  let nodeModuleSources = 0;
  let declarationSources = 0;
  let defaultLibrarySources = 0;
  let externalSources = 0;
  let sourceTextCharacters = 0;
  let evaluatedSourceTextCharacters = 0;
  let overlaySourceTextCharacters = 0;
  let projectSourceTextCharacters = 0;
  let nodeModuleSourceTextCharacters = 0;
  let declarationSourceTextCharacters = 0;
  let defaultLibrarySourceTextCharacters = 0;
  let externalSourceTextCharacters = 0;

  for (const sourceFile of sourceFiles) {
    const normalized = canonicalTypeSystemPath(sourceFile.fileName);
    const sourceTextLength = sourceFile.text.length;
    sourceTextCharacters += sourceTextLength;
    if (evaluatedSourcePaths.has(normalized)) {
      evaluatedSources += 1;
      evaluatedSourceTextCharacters += sourceTextLength;
    }
    if (overlaySourcePaths.has(normalized)) {
      overlaySources += 1;
      overlaySourceTextCharacters += sourceTextLength;
    }
    if (authoredSources.contains(normalized)) {
      projectSources += 1;
      projectSourceTextCharacters += sourceTextLength;
    } else if (normalized.includes('/node_modules/')) {
      nodeModuleSources += 1;
      nodeModuleSourceTextCharacters += sourceTextLength;
    } else if (!isDefaultLibrarySourceFile(normalized)) {
      externalSources += 1;
      externalSourceTextCharacters += sourceTextLength;
    }
    if (sourceFile.isDeclarationFile) {
      declarationSources += 1;
      declarationSourceTextCharacters += sourceTextLength;
    }
    if (isDefaultLibrarySourceFile(normalized)) {
      defaultLibrarySources += 1;
      defaultLibrarySourceTextCharacters += sourceTextLength;
    }
  }

  return {
    total: sourceFiles.length,
    evaluatedSources,
    overlaySources,
    projectSources,
    nodeModuleSources,
    declarationSources,
    defaultLibrarySources,
    externalSources,
    sourceTextCharacters,
    evaluatedSourceTextCharacters,
    overlaySourceTextCharacters,
    projectSourceTextCharacters,
    nodeModuleSourceTextCharacters,
    declarationSourceTextCharacters,
    defaultLibrarySourceTextCharacters,
    externalSourceTextCharacters,
  };
}

function typeSystemProgramSourceFileGroups(
  sourceFiles: readonly ts.SourceFile[],
  authoredSources: AuthoredSourceBoundary,
  evaluatedSourcePaths: ReadonlySet<string>,
  overlaySourcePaths: ReadonlySet<string>,
): readonly TypeSystemProgramSourceFileGroupStats[] {
  const groups = new Map<string, MutableTypeSystemProgramSourceFileGroupStats>();
  for (const sourceFile of sourceFiles) {
    recordTypeSystemProgramSourceFileGroup(
      groups,
      sourceFile.fileName,
      sourceFile.text.length,
      sourceFile.isDeclarationFile,
      authoredSources,
      evaluatedSourcePaths,
      overlaySourcePaths,
    );
  }
  return sortedTypeSystemProgramSourceFileGroups(groups);
}

function typeSystemRootFileStats(
  rootNames: readonly string[],
  authoredSources: AuthoredSourceBoundary,
  evaluatedSourcePaths: ReadonlySet<string>,
  overlaySourcePaths: ReadonlySet<string>,
  programSourceFilesByPath: ReadonlyMap<string, ts.SourceFile>,
): TypeSystemProgramSourceFileStats {
  let evaluatedSources = 0;
  let overlaySources = 0;
  let projectSources = 0;
  let nodeModuleSources = 0;
  let declarationSources = 0;
  let defaultLibrarySources = 0;
  let externalSources = 0;
  let sourceTextCharacters = 0;
  let evaluatedSourceTextCharacters = 0;
  let overlaySourceTextCharacters = 0;
  let projectSourceTextCharacters = 0;
  let nodeModuleSourceTextCharacters = 0;
  let declarationSourceTextCharacters = 0;
  let defaultLibrarySourceTextCharacters = 0;
  let externalSourceTextCharacters = 0;

  for (const rootName of rootNames) {
    const normalized = canonicalTypeSystemPath(rootName);
    const sourceTextLength = programSourceFilesByPath.get(normalized)?.text.length ?? 0;
    sourceTextCharacters += sourceTextLength;
    if (evaluatedSourcePaths.has(normalized)) {
      evaluatedSources += 1;
      evaluatedSourceTextCharacters += sourceTextLength;
    }
    if (overlaySourcePaths.has(normalized)) {
      overlaySources += 1;
      overlaySourceTextCharacters += sourceTextLength;
    }
    if (authoredSources.contains(normalized)) {
      projectSources += 1;
      projectSourceTextCharacters += sourceTextLength;
    } else if (normalized.includes('/node_modules/')) {
      nodeModuleSources += 1;
      nodeModuleSourceTextCharacters += sourceTextLength;
    } else if (!isDefaultLibrarySourceFile(normalized)) {
      externalSources += 1;
      externalSourceTextCharacters += sourceTextLength;
    }
    if (normalized.endsWith('.d.ts')) {
      declarationSources += 1;
      declarationSourceTextCharacters += sourceTextLength;
    }
    if (isDefaultLibrarySourceFile(normalized)) {
      defaultLibrarySources += 1;
      defaultLibrarySourceTextCharacters += sourceTextLength;
    }
  }

  return {
    total: rootNames.length,
    evaluatedSources,
    overlaySources,
    projectSources,
    nodeModuleSources,
    declarationSources,
    defaultLibrarySources,
    externalSources,
    sourceTextCharacters,
    evaluatedSourceTextCharacters,
    overlaySourceTextCharacters,
    projectSourceTextCharacters,
    nodeModuleSourceTextCharacters,
    declarationSourceTextCharacters,
    defaultLibrarySourceTextCharacters,
    externalSourceTextCharacters,
  };
}

function typeSystemRootFileGroups(
  rootNames: readonly string[],
  authoredSources: AuthoredSourceBoundary,
  evaluatedSourcePaths: ReadonlySet<string>,
  overlaySourcePaths: ReadonlySet<string>,
  programSourceFilesByPath: ReadonlyMap<string, ts.SourceFile>,
): readonly TypeSystemProgramSourceFileGroupStats[] {
  const groups = new Map<string, MutableTypeSystemProgramSourceFileGroupStats>();
  for (const rootName of rootNames) {
    const normalized = canonicalTypeSystemPath(rootName);
    const sourceFile = programSourceFilesByPath.get(normalized) ?? null;
    recordTypeSystemProgramSourceFileGroup(
      groups,
      rootName,
      sourceFile?.text.length ?? 0,
      sourceFile?.isDeclarationFile ?? normalized.endsWith('.d.ts'),
      authoredSources,
      evaluatedSourcePaths,
      overlaySourcePaths,
    );
  }
  return sortedTypeSystemProgramSourceFileGroups(groups);
}

interface MutableTypeSystemProgramSourceFileGroupStats {
  groupKind: TypeSystemProgramSourceFileGroupKind;
  groupKey: string;
  sourceFiles: number;
  sourceTextCharacters: number;
  declarationSources: number;
  evaluatedSources: number;
}

function recordTypeSystemProgramSourceFileGroup(
  groups: Map<string, MutableTypeSystemProgramSourceFileGroupStats>,
  fileName: string,
  sourceTextCharacters: number,
  isDeclarationFile: boolean,
  authoredSources: AuthoredSourceBoundary,
  evaluatedSourcePaths: ReadonlySet<string>,
  overlaySourcePaths: ReadonlySet<string>,
): void {
  const normalized = canonicalTypeSystemPath(fileName);
  const group = typeSystemProgramSourceFileGroup(normalized, authoredSources, overlaySourcePaths);
  const key = `${group.groupKind}:${group.groupKey}`;
  const current = groups.get(key) ?? {
    groupKind: group.groupKind,
    groupKey: group.groupKey,
    sourceFiles: 0,
    sourceTextCharacters: 0,
    declarationSources: 0,
    evaluatedSources: 0,
  };
  current.sourceFiles += 1;
  current.sourceTextCharacters += sourceTextCharacters;
  if (isDeclarationFile) {
    current.declarationSources += 1;
  }
  if (evaluatedSourcePaths.has(normalized)) {
    current.evaluatedSources += 1;
  }
  groups.set(key, current);
}

function typeSystemProgramSourceFileGroup(
  normalizedFileName: string,
  authoredSources: AuthoredSourceBoundary,
  overlaySourcePaths: ReadonlySet<string>,
): Pick<TypeSystemProgramSourceFileGroupStats, 'groupKind' | 'groupKey'> {
  if (overlaySourcePaths.has(normalizedFileName)) {
    return { groupKind: 'overlay-source', groupKey: 'semantic-runtime-overlay' };
  }
  if (isDefaultLibrarySourceFile(normalizedFileName)) {
    return { groupKind: 'default-library', groupKey: 'typescript-default-library' };
  }
  const packageName = typeSystemNodeModulePackageName(normalizedFileName);
  if (packageName != null) {
    return { groupKind: 'node-module-package', groupKey: packageName };
  }
  if (authoredSources.contains(normalizedFileName)) {
    return { groupKind: 'project-source', groupKey: 'project' };
  }
  return normalizedFileName.endsWith('.d.ts')
    ? { groupKind: 'external-declaration', groupKey: 'external-declarations' }
    : { groupKind: 'external-source', groupKey: 'external-source' };
}

function typeSystemProgramSourceFileRole(
  sourceFile: ts.SourceFile,
  authoredSources: AuthoredSourceBoundary,
  overlaySourcePaths: ReadonlySet<string>,
): SourceFileRole {
  const normalized = canonicalTypeSystemPath(sourceFile.fileName);
  if (overlaySourcePaths.has(normalized)) {
    return SourceFileRole.Generated;
  }
  if (sourceFile.isDeclarationFile || isDefaultLibrarySourceFile(normalized)) {
    return SourceFileRole.Declaration;
  }
  if (typeSystemNodeModulePackageName(normalized) != null) {
    return SourceFileRole.ExternalSource;
  }
  if (authoredSources.contains(normalized)) {
    return SourceFileRole.Unknown;
  }
  return SourceFileRole.ExternalSource;
}

function typeSystemNodeModulePackageName(normalizedFileName: string): string | null {
  const marker = '/node_modules/';
  const index = normalizedFileName.lastIndexOf(marker);
  if (index < 0) {
    return null;
  }
  const packagePath = normalizedFileName.slice(index + marker.length);
  const segments = packagePath.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return null;
  }
  if (segments[0] === '.pnpm') {
    const nested = packagePath.indexOf(marker);
    return nested < 0 ? '.pnpm' : typeSystemNodeModulePackageName(packagePath.slice(nested));
  }
  const [scope, packageName] = segments;
  return scope?.startsWith('@') && packageName != null
    ? `${scope}/${packageName}`
    : scope ?? null;
}

function sortedTypeSystemProgramSourceFileGroups(
  groups: ReadonlyMap<string, MutableTypeSystemProgramSourceFileGroupStats>,
): readonly TypeSystemProgramSourceFileGroupStats[] {
  return [...groups.values()]
    .sort((left, right) =>
      right.sourceTextCharacters - left.sourceTextCharacters
      || right.sourceFiles - left.sourceFiles
      || left.groupKind.localeCompare(right.groupKind)
      || left.groupKey.localeCompare(right.groupKey)
    );
}

function normalizedTypeSystemPathSet(
  fileNames: Iterable<string>,
): ReadonlySet<string> {
  return new Set([...fileNames].map((fileName) => canonicalTypeSystemPath(fileName)));
}

function typeSystemProgramRootNames(
  project: ProjectBootFrame,
  evaluatedSources: ReturnType<StaticProjectEvaluationResult['readEvaluatedSources']>,
  configRootFileNames: readonly string[] | null,
  overlaySourceFiles: readonly TypeSystemOverlaySource[],
): readonly string[] {
  const rootNames: string[] = [];
  const seen = new Set<string>();
  if (configRootFileNames == null) {
    for (const admission of project.sourceFiles) {
      if (!isTypeSystemProgramRootAdmission(admission)) {
        continue;
      }
      addUniqueTypeSystemRootName(rootNames, seen, resolveProjectPath(project.rootDir, admission.path));
    }
  } else {
    for (const fileName of configRootFileNames) {
      if (!isTypeSystemProgramRootSourceFile(fileName)) {
        continue;
      }
      addUniqueTypeSystemRootName(rootNames, seen, fileName);
    }
  }
  for (const source of evaluatedSources) {
    if (!isTypeSystemProgramRootAdmission(source.admission)) {
      continue;
    }
    if (!project.authoredSources.contains(source.sourceFile.fileName)) {
      continue;
    }
    if (!isTypeSystemProgramRootSourceFile(source.sourceFile.fileName)) {
      continue;
    }
    addUniqueTypeSystemRootName(rootNames, seen, source.sourceFile.fileName);
  }
  for (const overlaySourceFile of overlaySourceFiles) {
    addUniqueTypeSystemRootName(rootNames, seen, overlaySourceFile.fileName);
  }
  return rootNames;
}

function typeSystemDiagnosticSourcePaths(
  configRootFileNames: readonly string[] | null,
): ReadonlySet<string> | null {
  if (configRootFileNames == null) {
    return null;
  }
  return normalizedTypeSystemPathSet(
    configRootFileNames.filter(isTypeSystemProgramRootSourceFile),
  );
}

function addUniqueTypeSystemRootName(
  rootNames: string[],
  seen: Set<string>,
  fileName: string,
): void {
  const normalized = canonicalTypeSystemPath(fileName);
  if (seen.has(normalized)) {
    return;
  }
  seen.add(normalized);
  rootNames.push(fileName);
}

function isTypeSystemProgramRootAdmission(
  admission: Pick<SourceFileAdmission, 'language' | 'role' | 'path'>,
): boolean {
  return (
    admission.role === SourceFileRole.AppSource
    || admission.role === SourceFileRole.ToolingScript
    || admission.role === SourceFileRole.Declaration
  )
    && isStaticEvaluationSource(admission.language)
    && isTypeSystemProgramRootSourceFile(admission.path);
}

// The resolver lives as long as the new Program. Create its callback outside
// buildConfigured: V8 can otherwise share its closure context with the timed
// createProgram callback, retaining previousProgram and every earlier donor.
function createTypeSystemModuleResolver(
  project: ProjectBootFrame,
  options: ts.CompilerOptions,
  inputReadScope: SemanticRuntimeProjectInputReadScope,
  overlaySourcesByPath: ReadonlyMap<string, TypeSystemOverlaySource>,
): ProjectModuleResolver {
  const { rootDir, compilerOptions } = project;
  return new ProjectModuleResolver(rootDir, options, inputReadScope.host, fileName => {
    const owner = overlaySourcesByPath.get(canonicalTypeSystemPath(fileName))?.compilerContextFile ?? fileName;
    return compilerOptions.configurationForFile(owner)?.options ?? options;
  });
}

// Only a directly parsed TS script from this host is eligible. A redirect wrapper, evaluator tree,
// JS file or generated overlay has no entry. Do not retain a Program, checker or input host here.
const programScriptParses = new WeakMap<ts.SourceFile, {
  readonly fileName: string;
  readonly jsDocParsingMode: ts.JSDocParsingMode | undefined;
}>();

type TemplateImportFiles = ReadonlyMap<string, string | ts.SourceFile>;

// A sibling's generated import must not introduce a new declaration (and
// possibly a global augmentation) into the selected template's Program.
// Match the exact configured checker even when a rebind replaced its config
// object. Keep only the name unless this template checker can also use its exact script.
function templateImportFiles(
  base: TypeSystemProject | undefined,
  config: ProjectCompilerConfiguration | null,
  options: ts.CompilerOptions,
  evaluated: ReadonlyMap<string, ts.SourceFile> | undefined,
): TemplateImportFiles | null {
  if (base == null) return null;
  const owner = config == null ? base : base.diagnosticPrograms().find(candidate =>
    candidate.configFilePath != null && sameTypeSystemSourcePath(candidate.configFilePath, config.configFilePath));
  const files = new Map<string, string | ts.SourceFile>();
  if (owner != null) {
    // Rebinding can replace the options object. Require equal compiler settings, not just an equal target.
    const share = evaluated && isDeepStrictEqual(owner.program.getCompilerOptions(), options);
    for (const source of owner.program.getSourceFiles()) {
      if (!owner.readOverlaySourceForProgramSourceFile(source)) {
        const key = canonicalTypeSystemPath(source.fileName);
        files.set(key, share && evaluated.get(key)?.text === source.text && programScriptParses.has(source)
          ? source
          : source.fileName);
      }
    }
  }
  return files;
}

function resolveTemplateImport(
  files: TemplateImportFiles,
  containingFile: string,
  specifier: string,
): ts.ResolvedModuleWithFailedLookupLocations {
  const target = path.resolve(path.dirname(containingFile), specifier);
  const file = files.get(canonicalTypeSystemPath(target));
  const resolvedFileName = typeof file === 'string' ? file : file?.fileName;
  if (resolvedFileName == null) return { resolvedModule: undefined };
  const extension = /\.d\.[cm]?ts$/iu.exec(resolvedFileName)?.[0] ?? path.extname(resolvedFileName);
  return { resolvedModule: { resolvedFileName, extension } };
}

function createTypeSystemCompilerHost(
  options: ts.CompilerOptions,
  byPath: ReadonlyMap<string, ts.SourceFile>,
  overlaySourcesByPath: ReadonlyMap<string, TypeSystemOverlaySource>,
  projectRootDir: string,
  inputReadScope: SemanticRuntimeProjectInputReadScope,
  moduleResolver: ProjectModuleResolver,
  templateImports: TemplateImportFiles | null,
): ts.CompilerHost {
  const inputHost = inputReadScope.host;
  const compilerHost = ts.createCompilerHost(options, true);
  compilerHost.fileExists = (fileName) => inputHost.fileExists(fileName);
  compilerHost.readFile = (fileName) => inputHost.readFile(fileName);
  compilerHost.directoryExists = (directoryName) => inputHost.directoryExists(directoryName);
  compilerHost.getDirectories = (directoryName) => inputHost.readDirectory(directoryName)
    .map((entry) => path.join(directoryName, entry))
    .filter((entry) => inputHost.directoryExists(entry));
  // Project-authored paths remain in the locator space selected at boot even when the host exposes that root through
  // an OS alias (for example macOS /var -> /private/var). Dependencies outside that root retain physical identity.
  compilerHost.realpath = (fileName) => moduleResolver.moduleIdentityPath(fileName);
  compilerHost.readDirectory = (rootDir, extensions, excludes, includes, depth) =>
    [...inputHost.matchFiles(rootDir, extensions, excludes, includes, depth)];
  compilerHost.resolveModuleNameLiterals = (
    moduleLiterals,
    containingFile,
    redirectedReference,
    _resolutionOptions,
    containingSourceFile,
  ) => {
    if (templateImports && overlaySourcesByPath.get(canonicalTypeSystemPath(containingFile))?.declarationImportsOnly) {
      return moduleLiterals.map(literal => resolveTemplateImport(templateImports, containingFile, literal.text));
    }
    return moduleLiterals.map((moduleLiteral) => moduleResolver.resolveModuleName(
      moduleLiteral.text,
      containingFile,
      redirectedReference,
      ts.getModeForUsageLocation(
        containingSourceFile, moduleLiteral, redirectedReference?.commandLine.options ?? moduleResolver.optionsForFile(containingFile),
      ),
    ).typescript);
  };
  compilerHost.getModuleResolutionCache = () => moduleResolver.getModuleResolutionCache();
  // Recheck by default: a linked package may have been retargeted even when the script is unchanged.
  // Only previousTemplateProgram can override this after proving current coverage and excluding links.
  compilerHost.hasInvalidatedResolutions = () => true;
  // TypeScript 5.9 and 6 consult a separate host hook for @typescript/lib-* replacements.
  // It is not in CompilerHost's public declarations. Recheck both hits and misses under
  // this receipt; a reused Program otherwise inherits old library paths without probing.
  Object.assign(compilerHost, { hasInvalidatedLibResolutions: () => true });
  const matchedPackages = new WeakMap<object, object>();
  compilerHost.getSourceFile = (
    fileName,
    languageVersionOrOptions,
    onError,
    shouldCreateNewSourceFile,
  ) => {
    const key = canonicalTypeSystemPath(fileName);
    const overlay = overlaySourcesByPath.get(key);
    const existing = overlay ?? byPath.get(key);
    if (existing != null) {
      // Same-script sharing as in a TS document registry, but only from this template's current
      // base. Bindings may be shared; types, signatures, diagnostics and resolutions may not.
      // Keep evaluator ASTs separate and always parse generated overlays in this Program.
      const input = languageVersionOrOptions;
      const script = overlay == null ? templateImports?.get(key) : undefined;
      if (!shouldCreateNewSourceFile && typeof script === 'object' && typeof input === 'object') {
        const parsed = programScriptParses.get(script);
        if (parsed?.fileName === fileName && script.fileName === fileName
          && input.languageVersion === script.languageVersion && input.impliedNodeFormat === script.impliedNodeFormat
          && input.jsDocParsingMode === parsed.jsDocParsingMode
          && sameScriptPackage(script, input, matchedPackages)) return script;
      }
      const kind = overlay?.scriptKind ?? scriptKindForTypeSystemPath(fileName);
      const source = ts.createSourceFile(fileName, existing.text, input, true, kind);
      if (templateImports == null && overlay == null && typeof input === 'object'
        && (kind === ts.ScriptKind.TS || kind === ts.ScriptKind.TSX)) {
        programScriptParses.set(source, { fileName, jsDocParsingMode: input.jsDocParsingMode });
      }
      return source;
    }
    // Structural reuse can request the same dependencies again while rebuilding.
    // Keep the host and parse-policy checks, not another digest of each file.
    const source = inputReadScope.readFileWithRevision(fileName);
    if (source === undefined) {
      onError?.(`Source file '${fileName}' is unavailable in the current project-input generation.`);
      return undefined;
    }
    return sharedCompilerHostSourceFileCache.readOrCreate(
      fileName,
      languageVersionOrOptions,
      options,
      projectRootDir,
      shouldCreateNewSourceFile,
      source.revision,
      () => ts.createSourceFile(
        fileName,
        source.text,
        languageVersionOrOptions,
        true,
        scriptKindForTypeSystemPath(fileName),
      ),
    );
  };
  return compilerHost;
}

function scriptKindForTypeSystemPath(fileName: string): ts.ScriptKind {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.tsx') {
    return ts.ScriptKind.TSX;
  }
  if (extension === '.jsx') {
    return ts.ScriptKind.JSX;
  }
  if (extension === '.js' || extension === '.mjs' || extension === '.cjs') {
    return ts.ScriptKind.JS;
  }
  if (extension === '.json') {
    return ts.ScriptKind.JSON;
  }
  return ts.ScriptKind.TS;
}

function classDeclarationForTarget(
  checker: ts.TypeChecker,
  node: ts.Node,
): ts.ClassLikeDeclarationBase | null {
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return node;
  }
  if (
    ts.isIdentifier(node)
    && (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent))
    && node.parent.name === node
  ) {
    return node.parent;
  }
  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node) ?? null;
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0] ?? null;
    if (declaration != null && (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration))) {
      return declaration;
    }
  }
  return null;
}

function declaredClassInstanceType(
  checker: ts.TypeChecker,
  declaration: ts.ClassLikeDeclarationBase,
): ts.Type | null {
  const symbol = declaration.name == null ? checker.getSymbolAtLocation(declaration) : checker.getSymbolAtLocation(declaration.name);
  return symbol == null ? null : checker.getDeclaredTypeOfSymbol(symbol);
}

function constructedReturnType(
  checker: ts.TypeChecker,
  type: ts.Type,
): ts.Type | null {
  // Constructors instantiate one runtime target shape; overload-sensitive authored calls use the call projector instead.
  return checkerConstructReturnTypeUnion(checker, type);
}

function classDeclarationFromDeclaration(
  declaration: ts.Declaration,
): ts.ClassLikeDeclarationBase | null {
  if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) {
    return declaration;
  }
  if (ts.isVariableDeclaration(declaration) && declaration.initializer != null && ts.isClassExpression(declaration.initializer)) {
    return declaration.initializer;
  }
  return null;
}

function classDeclarationKey(
  declaration: ts.ClassLikeDeclarationBase,
): string {
  const sourceFile = declaration.getSourceFile();
  return `${sourceFile.fileName}:${declaration.pos}:${declaration.end}`;
}

function resolveProjectPath(rootDir: string, fileName: string): string {
  return path.isAbsolute(fileName) ? fileName : path.join(rootDir, fileName);
}

function strictCanonicalHostPath(fileName: string, label: string): string {
  if (!path.isAbsolute(fileName)) {
    throw new Error(`${label} lookup requires an absolute host path; received '${fileName}'.`);
  }
  return canonicalTypeSystemPath(path.resolve(fileName));
}

function resolveStrictRelativePath(rootDir: string, relativePath: string, label: string): string {
  if (path.isAbsolute(relativePath)) {
    throw new Error(`${label} lookup requires a relative path; received '${relativePath}'.`);
  }
  return path.resolve(rootDir, relativePath);
}

function isTypeSystemProgramRootSourceFile(fileName: string): boolean {
  switch (path.extname(fileName).toLowerCase()) {
    case '.ts':
    case '.tsx':
    case '.mts':
    case '.cts':
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return true;
    default:
      return false;
  }
}

function measureTypeSystemProjectPhase<TValue>(
  phases: TypeSystemProjectPhaseTiming[],
  name: TypeSystemProjectPhaseName,
  read: () => TValue,
  itemCount?: (value: TValue) => number | undefined,
): TValue {
  const started = performance.now();
  const value = read();
  phases.push({
    name,
    milliseconds: performance.now() - started,
    itemCount: itemCount?.(value),
  });
  return value;
}
