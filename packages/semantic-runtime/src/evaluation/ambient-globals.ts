import path from 'node:path';
import ts from 'typescript';
import type { ProjectBootFrame, SourceFileAdmission } from '../boot/frames.js';
import {
  SourceFileRole,
  SourceLanguage,
} from '../kernel/address.js';
import { isStaticEvaluationGlobalName } from '../expression/global-names.js';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import { EvaluationBoundaryKind, EvaluationBoundaryValue } from './values.js';
import type { StaticEvaluationRuntimeHost } from './evaluator.js';

interface CompilerLibrarySource {
  readonly fileName: string;
  readonly text: string;
}

/**
 * Project-local ambient global declarations that bundlers or host environments provide at runtime.
 */
export class StaticEvaluationAmbientGlobalDeclarations {
  constructor(
    /** Ambient variable names visible to project source evaluation. */
    private names: ReadonlySet<string>,
    private pendingLibraries: readonly CompilerLibrarySource[] = [],
  ) {}

  resolveIdentifier(
    identifier: ts.Identifier,
  ): EvaluationBoundaryValue | null {
    const name = identifier.text;
    if (isStaticEvaluationGlobalName(name)) {
      return null;
    }
    return this.names.has(name) || this.allNames().has(name)
      ? new EvaluationBoundaryValue(EvaluationBoundaryKind.HostEnvironment, name, identifier)
      : null;
  }

  readNameCount(): number {
    return this.allNames().size;
  }

  // Local bindings, project declarations and host intrinsics don't need a
  // library AST. A fallback (including a miss) needs the full set of names once.
  private allNames(): ReadonlySet<string> {
    if (this.pendingLibraries.length > 0) {
      const names = new Set(this.names);
      for (const { fileName, text } of this.pendingLibraries) {
        const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
        collectAmbientValueNames(sourceFile.statements, names);
      }
      this.names = names;
      this.pendingLibraries = [];
    }
    return this.names;
  }
}

/**
 * Read ambient value globals from project `.d.ts` files and TypeScript libs for static evaluation.
 */
export function readStaticEvaluationAmbientGlobalDeclarations(
  project: ProjectBootFrame,
  inputHost: SemanticRuntimeProjectInputHost,
): StaticEvaluationAmbientGlobalDeclarations {
  const names = new Set<string>();
  const libraries = captureCompilerLibraries(project, inputHost);
  for (const admission of project.sourceFiles) {
    if (!isAmbientDeclarationAdmission(admission)) {
      continue;
    }
    const fileName = path.resolve(project.rootDir, admission.path);
    const text = inputHost.readFile(fileName);
    const sourceFile = text == null
      ? null
      : ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (sourceFile?.isDeclarationFile !== true) {
      continue;
    }
    collectSourceFileAmbientGlobalNames(sourceFile, names);
  }
  return new StaticEvaluationAmbientGlobalDeclarations(names, libraries);
}

/**
 * Layer project ambient globals behind caller-provided runtime host intrinsics.
 */
export function withStaticEvaluationAmbientGlobals(
  runtimeHost: StaticEvaluationRuntimeHost,
  ambientGlobals: StaticEvaluationAmbientGlobalDeclarations,
): StaticEvaluationRuntimeHost {
  const baseBranchOperations = runtimeHost.graphIsolatedBranchOperations;
  return {
    ...runtimeHost,
    graphIsolatedBranchOperations: baseBranchOperations == null
      ? undefined
      : {
          ...baseBranchOperations,
          resolveIdentifier: (identifier, environment, moduleKey) =>
            baseBranchOperations.resolveIdentifier?.(identifier, environment, moduleKey)
            ?? ambientGlobals.resolveIdentifier(identifier),
        },
    resolveIdentifier: (identifier, environment, moduleKey) =>
      runtimeHost.resolveIdentifier?.(identifier, environment, moduleKey)
      ?? ambientGlobals.resolveIdentifier(identifier),
  };
}

function isAmbientDeclarationAdmission(
  admission: Pick<SourceFileAdmission, 'language' | 'role'>,
): boolean {
  return admission.language === SourceLanguage.TypeScript && admission.role === SourceFileRole.Declaration;
}

function collectSourceFileAmbientGlobalNames(
  sourceFile: ts.SourceFile,
  names: Set<string>,
): void {
  if (!ts.isExternalModule(sourceFile)) {
    collectAmbientValueNames(sourceFile.statements, names);
  }
  for (const statement of sourceFile.statements) {
    if (isDeclareGlobalStatement(statement)) {
      collectAmbientValueNames(statement.body.statements, names);
    }
  }
}

function isDeclareGlobalStatement(
  statement: ts.Statement,
): statement is ts.ModuleDeclaration & { readonly body: ts.ModuleBlock } {
  return ts.isModuleDeclaration(statement)
    && ts.isIdentifier(statement.name)
    && statement.name.text === 'global'
    && statement.body != null
    && ts.isModuleBlock(statement.body);
}

function captureCompilerLibraries(
  project: ProjectBootFrame,
  inputHost: SemanticRuntimeProjectInputHost,
): CompilerLibrarySource[] {
  const options = project.compilerOptions.options;
  if (options.noLib === true) {
    return [];
  }
  const defaultLibFilePath = ts.getDefaultLibFilePath(options);
  const libDirectory = path.dirname(defaultLibFilePath);
  const entries = options.lib == null || options.lib.length === 0
    ? [defaultLibFilePath]
    : options.lib.map((lib) => resolveCompilerLibFileName(libDirectory, lib));
  const visited = new Set<string>();
  const libraries: CompilerLibrarySource[] = [];
  for (const entry of entries) {
    captureCompilerLibrary(inputHost, entry, libraries, visited);
  }
  return libraries;
}

function captureCompilerLibrary(
  inputHost: SemanticRuntimeProjectInputHost,
  fileName: string,
  libraries: CompilerLibrarySource[],
  visited: Set<string>,
): void {
  const normalized = normalizeAmbientLibFileName(fileName);
  if (visited.has(normalized)) {
    return;
  }
  visited.add(normalized);
  const text = inputHost.readFile(fileName);
  if (text == null) {
    return;
  }
  // Follow every reference while the input scope is live. Only parsing the
  // captured strings may be deferred, never a project/overlay read.
  libraries.push({ fileName, text });
  const directory = path.dirname(fileName);
  for (const reference of ts.preProcessFile(text, false).libReferenceDirectives) {
    captureCompilerLibrary(
      inputHost,
      resolveCompilerLibFileName(directory, reference.fileName),
      libraries,
      visited,
    );
  }
}

function resolveCompilerLibFileName(
  libDirectory: string,
  lib: string,
): string {
  const normalized = lib.toLowerCase();
  const fileName = normalized.startsWith('lib.') && normalized.endsWith('.d.ts')
    ? normalized
    : `lib.${normalized.replace(/\.d\.ts$/u, '')}.d.ts`;
  return path.join(libDirectory, fileName);
}

function normalizeAmbientLibFileName(fileName: string): string {
  const resolved = path.resolve(fileName).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function collectAmbientValueNames(
  statements: ts.NodeArray<ts.Statement>,
  names: Set<string>,
): void {
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.add(declaration.name.text);
        }
      }
      continue;
    }
    if (ts.isFunctionDeclaration(statement) && statement.name != null) {
      names.add(statement.name.text);
      continue;
    }
    if (ts.isClassDeclaration(statement) && statement.name != null) {
      names.add(statement.name.text);
      continue;
    }
    if (ts.isEnumDeclaration(statement)) {
      names.add(statement.name.text);
    }
  }
}
