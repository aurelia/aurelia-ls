import path from 'node:path';
import ts from 'typescript';
import type { TypeSystemProject } from './project.js';
import type { TypeSystemOverlaySource, TypeSystemOverlaySourceSegment } from './overlay.js';
import type { SemanticRuntimeProjectInputReadScope } from '../kernel/project-input.js';
import { observeSemanticRuntimePhase } from '../telemetry/phase.js';
import type { AddressHandle, ProductHandle } from '../kernel/handles.js';
import { sameTypeSystemSourcePath } from './source-file-path.js';

export type TypeSystemDiagnosticPhase =
  | 'config'
  | 'global'
  | 'options'
  | 'syntactic'
  | 'semantic'
  | 'declaration';

export type TypeSystemDiagnosticCategory =
  | 'error'
  | 'warning'
  | 'suggestion'
  | 'message';

export interface TypeSystemDiagnosticSourceSpan {
  readonly fileName: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly character: number;
}

export interface TypeSystemDiagnosticRelatedInformation {
  readonly category: TypeSystemDiagnosticCategory;
  readonly code: number;
  readonly message: string;
  readonly typescriptSource: string | null;
  readonly source: TypeSystemDiagnosticSourceSpan | null;
}

export interface TypeSystemDiagnostic {
  readonly phase: TypeSystemDiagnosticPhase;
  readonly category: TypeSystemDiagnosticCategory;
  readonly code: number;
  readonly message: string;
  readonly typescriptSource: string | null;
  readonly source: TypeSystemDiagnosticSourceSpan | null;
  readonly relatedInformation: readonly TypeSystemDiagnosticRelatedInformation[];
}

export interface TypeSystemOverlayDiagnosticAuthoredSource {
  readonly semanticProductHandle: ProductHandle | null;
  readonly sourceAddressHandle: AddressHandle;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
  readonly label: string | null;
}

export interface TypeSystemOverlayDiagnostic {
  readonly diagnostic: TypeSystemDiagnostic;
  readonly overlaySourceKind: string;
  readonly overlayOriginKey: string;
  readonly overlayFileName: string;
  readonly segment: TypeSystemOverlaySourceSegment | null;
  readonly semanticProductHandle: ProductHandle | null;
  readonly authoredSource: TypeSystemOverlayDiagnosticAuthoredSource | null;
}

const diagnosticsByProject = new WeakMap<TypeSystemProject, readonly TypeSystemDiagnostic[]>();
const diagnosticsByProjectAndSource = new WeakMap<TypeSystemProject, Map<string, readonly TypeSystemDiagnostic[]>>();
const overlayDiagnosticsByProject = new WeakMap<TypeSystemProject, {
  readonly sources: readonly TypeSystemOverlaySource[];
  readonly checked: Map<string, readonly TypeSystemOverlayDiagnostic[]>;
  readonly scope: SemanticRuntimeProjectInputReadScope;
}>();

/** Read ordinary TypeScript project diagnostics from the Program epoch owned by semantic-runtime. */
export function readTypeSystemProjectDiagnostics(
  typeSystem: TypeSystemProject,
): readonly TypeSystemDiagnostic[] {
  const cached = diagnosticsByProject.get(typeSystem);
  if (cached != null) {
    return cached;
  }
  const diagnostics = projectWideDiagnostics(typeSystem);
  for (const sourceFile of typeSystem.readProjectDiagnosticProgramSourceFiles()) {
    diagnostics.push(...programSourceDiagnostics(typeSystem, sourceFile.fileName));
  }
  const result = [...deduplicateTypeSystemDiagnostics(diagnostics)].sort(compareTypeSystemDiagnostics);
  diagnosticsByProject.set(typeSystem, result);
  return result;
}

function projectWideDiagnostics(typeSystem: TypeSystemProject): TypeSystemDiagnostic[] {
  return [
    ...typeSystem.configDiagnostics.map((diagnostic) =>
      typeSystemDiagnostic('config', diagnostic, typeSystem.project.compilerOptions.configPathForDiagnostic(diagnostic))
    ),
    ...typeSystem.diagnosticPrograms().flatMap(project => [
      ...project.program.getGlobalDiagnostics().map(diagnostic => typeSystemDiagnostic('global', diagnostic)),
      ...project.program.getOptionsDiagnostics().map(diagnostic => typeSystemDiagnostic('options', diagnostic, project.configFilePath)),
    ]),
  ];
}

function programSourceDiagnostics(typeSystem: TypeSystemProject, fileName: string): TypeSystemDiagnostic[] {
  typeSystem = typeSystem.forSourceFile(fileName);
  const sourceFile = typeSystem.readProgramSourceFileByHostPath(fileName);
  if (sourceFile == null) return [];
  return [
    ...typeSystem.program.getSyntacticDiagnostics(sourceFile).map((diagnostic) =>
      typeSystemDiagnostic('syntactic', diagnostic)
    ),
    ...typeSystem.program.getSemanticDiagnostics(sourceFile).map((diagnostic) =>
      typeSystemDiagnostic('semantic', diagnostic)
    ),
    ...typeSystem.program.getDeclarationDiagnostics(sourceFile).map((diagnostic) =>
      typeSystemDiagnostic('declaration', diagnostic)
    ),
  ];
}

/** Read ordinary TypeScript diagnostics for one source/config file without spending every project source file. */
export function readTypeSystemProjectSourceDiagnostics(
  typeSystem: TypeSystemProject,
  fileName: string,
): readonly TypeSystemDiagnostic[] {
  const hostFileName = path.isAbsolute(fileName)
    ? path.resolve(fileName)
    : path.resolve(typeSystem.project.rootDir, fileName);
  const sourceFile = typeSystem.readProgramSourceFileByHostPath(hostFileName);
  let diagnosticsBySource = diagnosticsByProjectAndSource.get(typeSystem);
  if (diagnosticsBySource == null) {
    diagnosticsBySource = new Map();
    diagnosticsByProjectAndSource.set(typeSystem, diagnosticsBySource);
  }
  const cacheKey = typeSystemDiagnosticSourceCacheKey(typeSystem, hostFileName, sourceFile);
  const cached = diagnosticsBySource.get(cacheKey);
  if (cached != null) {
    return cached;
  }
  const cachedProjectDiagnostics = diagnosticsByProject.get(typeSystem);
  if (cachedProjectDiagnostics != null) {
    const result = cachedProjectDiagnostics.filter((diagnostic) =>
      typeSystemDiagnosticMatchesSource(diagnostic, hostFileName)
    );
    diagnosticsBySource.set(cacheKey, result);
    return result;
  }

  const diagnostics = projectWideDiagnostics(typeSystem)
    .filter((diagnostic) => typeSystemDiagnosticMatchesSource(diagnostic, hostFileName));

  if (sourceFile != null && typeSystem.isProjectDiagnosticSourceFile(sourceFile)) {
    diagnostics.push(...programSourceDiagnostics(typeSystem, sourceFile.fileName)
      .filter((diagnostic) => typeSystemDiagnosticMatchesSource(diagnostic, hostFileName)));
  }

  const result = [...deduplicateTypeSystemDiagnostics(diagnostics)].sort(compareTypeSystemDiagnostics);
  diagnosticsBySource.set(cacheKey, result);
  return result;
}

/** Reuse the shared checker's resolution evidence even on a document hit. */
export function observeOverlayDiagnosticInputs(typeSystem: TypeSystemProject): void {
  const cache = overlayDiagnosticsByProject.get(typeSystem);
  if (cache) {
    const generation = typeSystem.project.inputGeneration;
    for (const read of cache.scope.readRegisteredInputs()) generation.observeScopedRead(read);
  }
}

/** Keep a single Program with all overlay roots. Only type-check the requested
 * origins; a later project read spends the remainder and retains global order. */
export function readTypeSystemOverlayDiagnostics(
  typeSystem: TypeSystemProject,
  origins?: ReadonlySet<string>,
): readonly TypeSystemOverlayDiagnostic[] {
  const generation = typeSystem.project.inputGeneration;
  let cache = overlayDiagnosticsByProject.get(typeSystem);
  if (!cache) {
    cache = {
      sources: typeSystem.readOverlaySources(),
      checked: new Map(),
      scope: generation.createReadScope('overlay-checker-diagnostics'),
    };
    overlayDiagnosticsByProject.set(typeSystem, cache);
  } else {
    // Prior checks can populate the shared checker's resolution caches. A
    // later origin can depend on those host reads without repeating them.
    observeOverlayDiagnosticInputs(typeSystem);
  }
  const { scope, sources, checked } = cache;
  const selected = origins ? sources.filter(source => origins.has(source.originKey)) : sources;
  const collect = () => generation.withReadScope(scope, () => selected.flatMap(source => {
    const existing = checked.get(source.originKey);
    if (existing) return existing;
    const diagnostics = overlaySourceDiagnostics(typeSystem, source);
    checked.set(source.originKey, diagnostics);
    return diagnostics;
  }));
  // Observe one checker pass over all selected misses. Reading cached rows
  // does not run the checker and must not manufacture a diagnostic interval.
  const rows = selected.some(source => !checked.has(source.originKey))
    ? observeSemanticRuntimePhase('overlay-diagnostics', collect)
    : collect();
  return rows.sort((left, right) =>
    compareTypeSystemDiagnostics(left.diagnostic, right.diagnostic)
    || left.overlayOriginKey.localeCompare(right.overlayOriginKey)
  );
}

function overlaySourceDiagnostics(
  typeSystem: TypeSystemProject,
  overlay: TypeSystemOverlaySource,
): readonly TypeSystemOverlayDiagnostic[] {
  return programSourceDiagnostics(typeSystem, overlay.fileName).map(diagnostic => {
    const segment = diagnostic.source?.start == null
      ? null
      : typeSystem.readOverlaySourceSegmentAt(overlay.fileName, diagnostic.source.start);
    return {
      diagnostic,
      overlaySourceKind: overlay.kind,
      overlayOriginKey: overlay.originKey,
      overlayFileName: overlay.fileName,
      segment,
      semanticProductHandle: segment?.semanticProductHandle ?? null,
      authoredSource: authoredSourceForOverlayDiagnostic(segment, diagnostic),
    };
  });
}

function authoredSourceForOverlayDiagnostic(
  segment: TypeSystemOverlaySourceSegment | null,
  diagnostic: TypeSystemDiagnostic,
): TypeSystemOverlayDiagnosticAuthoredSource | null {
  if (segment?.sourceAddressHandle == null) {
    return null;
  }
  const copied = copiedSourceDiagnosticSpan(segment, diagnostic);
  return {
    semanticProductHandle: segment.semanticProductHandle,
    sourceAddressHandle: segment.sourceAddressHandle,
    sourceStart: copied?.start ?? segment.sourceStart,
    sourceEnd: copied?.end ?? segment.sourceEnd,
    label: segment.label,
  };
}

function copiedSourceDiagnosticSpan(
  segment: TypeSystemOverlaySourceSegment,
  diagnostic: TypeSystemDiagnostic,
): { readonly start: number; readonly end: number } | null {
  if (
    segment.sourceStart == null
    || segment.sourceEnd == null
    || diagnostic.source == null
  ) {
    return null;
  }
  const generatedLength = segment.generatedEnd - segment.generatedStart;
  const sourceLength = segment.sourceEnd - segment.sourceStart;
  if (generatedLength !== sourceLength || generatedLength < 0) {
    return null;
  }
  const startOffset = clamp(diagnostic.source.start - segment.generatedStart, 0, generatedLength);
  const endOffset = clamp(diagnostic.source.end - segment.generatedStart, startOffset, generatedLength);
  return {
    start: segment.sourceStart + startOffset,
    end: segment.sourceStart + endOffset,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function typeSystemDiagnostic(
  phase: TypeSystemDiagnosticPhase,
  diagnostic: ts.Diagnostic,
  fallbackFileName: string | null = null,
): TypeSystemDiagnostic {
  return {
    phase,
    category: diagnosticCategory(diagnostic.category),
    code: diagnostic.code,
    message: diagnosticMessageText(diagnostic.messageText),
    typescriptSource: diagnostic.source ?? null,
    source: diagnosticSourceSpan(diagnostic, fallbackFileName),
    relatedInformation: (diagnostic.relatedInformation ?? []).map(typeSystemDiagnosticRelatedInformation),
  };
}

function typeSystemDiagnosticRelatedInformation(
  diagnostic: ts.DiagnosticRelatedInformation,
): TypeSystemDiagnosticRelatedInformation {
  return {
    category: diagnosticCategory(diagnostic.category),
    code: diagnostic.code,
    message: diagnosticMessageText(diagnostic.messageText),
    typescriptSource: diagnosticSourceLabel(diagnostic),
    source: diagnosticSourceSpan(diagnostic),
  };
}

function diagnosticSourceLabel(
  diagnostic: ts.Diagnostic | ts.DiagnosticRelatedInformation,
): string | null {
  return (diagnostic as { readonly source?: string }).source ?? null;
}

function diagnosticSourceSpan(
  diagnostic: Pick<ts.Diagnostic, 'file' | 'start' | 'length'>,
  fallbackFileName: string | null = null,
): TypeSystemDiagnosticSourceSpan | null {
  if (diagnostic.file != null && diagnostic.start != null && diagnostic.length != null) {
    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    return {
      fileName: diagnostic.file.fileName,
      start: diagnostic.start,
      end: diagnostic.start + diagnostic.length,
      line: position.line,
      character: position.character,
    };
  }
  if (diagnostic.file != null) {
    return {
      fileName: diagnostic.file.fileName,
      start: 0,
      end: 0,
      line: 0,
      character: 0,
    };
  }
  if (fallbackFileName == null) {
    return null;
  }
  return {
    fileName: fallbackFileName.replace(/\\/g, '/'),
    start: 0,
    end: 0,
    line: 0,
    character: 0,
  };
}

function diagnosticMessageText(message: string | ts.DiagnosticMessageChain): string {
  if (typeof message === 'string') {
    return message;
  }
  const next = message.next?.map(diagnosticMessageText) ?? [];
  return [message.messageText, ...next].join('\n');
}

function diagnosticCategory(category: ts.DiagnosticCategory): TypeSystemDiagnosticCategory {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return 'error';
    case ts.DiagnosticCategory.Warning:
      return 'warning';
    case ts.DiagnosticCategory.Suggestion:
      return 'suggestion';
    case ts.DiagnosticCategory.Message:
      return 'message';
  }
}

function deduplicateTypeSystemDiagnostics(
  diagnostics: readonly TypeSystemDiagnostic[],
): readonly TypeSystemDiagnostic[] {
  const byKey = new Map<string, TypeSystemDiagnostic>();
  for (const diagnostic of diagnostics) {
    byKey.set(typeSystemDiagnosticKey(diagnostic), diagnostic);
  }
  return [...byKey.values()];
}

function typeSystemDiagnosticKey(diagnostic: TypeSystemDiagnostic): string {
  return [
    diagnostic.phase,
    diagnostic.category,
    diagnostic.code,
    diagnostic.typescriptSource ?? '',
    diagnostic.source?.fileName ?? '',
    diagnostic.source?.start ?? '',
    diagnostic.source?.end ?? '',
    diagnostic.message,
  ].join('\0');
}

function compareTypeSystemDiagnostics(
  left: TypeSystemDiagnostic,
  right: TypeSystemDiagnostic,
): number {
  return (left.source?.fileName ?? '').localeCompare(right.source?.fileName ?? '')
    || (left.source?.start ?? -1) - (right.source?.start ?? -1)
    || left.phase.localeCompare(right.phase)
    || left.category.localeCompare(right.category)
    || left.code - right.code
    || left.message.localeCompare(right.message);
}

function typeSystemDiagnosticMatchesSource(
  diagnostic: TypeSystemDiagnostic,
  fileName: string,
): boolean {
  return diagnostic.source?.fileName != null
    && sameTypeSystemSourcePath(diagnostic.source.fileName, fileName);
}

function typeSystemDiagnosticSourceCacheKey(
  typeSystem: TypeSystemProject,
  fileName: string,
  sourceFile: ts.SourceFile | null,
): string {
  if (sourceFile != null) {
    return sourceFile.fileName.replace(/\\/g, '/');
  }
  if (
    typeSystem.configFilePath != null
    && sameTypeSystemSourcePath(typeSystem.configFilePath, fileName)
  ) {
    return typeSystem.configFilePath.replace(/\\/g, '/');
  }
  return fileName.replace(/\\/g, '/');
}
