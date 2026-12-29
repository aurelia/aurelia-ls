import path from 'node:path';
import { SourceFileRole, SourceLanguage } from '../kernel/address.js';
import ts from 'typescript';
import { normalizeModuleKey } from '../evaluation/module-graph.js';
import { EvaluationRead, StaticEvaluationExpressionReader } from '../evaluation/expression-reader.js';
import { readStaticValueProperty, StaticValueMemberReadKind } from '../evaluation/property-access.js';
import { staticClassMemberName } from '../evaluation/class-values.js';
import { hasStaticModifier } from '../evaluation/ts-syntax.js';
import { EvaluationObjectPropertyState, EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import type { AddressHandle, EvidenceHandle } from '../kernel/handles.js';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import type { StaticModuleEvaluationResult } from '../evaluation/module-evaluation-result.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { SourceFileAdmission } from '../boot/frames.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule } from '../framework/versions.js';
import type { ResourceMetadataSelection } from '../framework/app-framework.js';
import type { HtmlPackageExports } from './html-package-imports.js';
import { NamedResourceRecognizer } from './named-resource-recognizer.js';
import type { ResourceRecognitionObservation } from './resource-observation.js';

/** Lookup over exactly one recognition pass's ordered admissions, including evaluated and package-bridge sources.
 * No template contents, convention decisions, or file-existence probes are retained here. */
export class ResourceSourceIndex {
  private readonly hostPaths = new Map<string, SourceFileAdmission>();
  private examined = 0;
  private readonly templates = new Map<string, number[]>();
  private readonly modules = new Map<string, number>();
  private nextTemplate = 0;
  private nextModule = 0;

  constructor(
    readonly root: string | null,
    readonly files: readonly SourceFileAdmission[],
  ) {}

  /** Imported values identify the producing file. Match the first admission, not only boot templates. */
  imported(absolutePath: string, importer: string): SourceFileAdmission | null {
    const target = importedKey(absolutePath);
    // Standalone contexts can supply no project root; their lookup base is per source.
    if (this.root == null) {
      const base = path.dirname(importer);
      return this.files.find(file => importedKey(path.resolve(base, file.path)) === target) ?? null;
    }
    const match = this.hostPaths.get(target);
    if (match) return match;

    // Stop at the first match as before. Later lookups can use the completed
    // prefix, including misses, without paying for an otherwise unused tail.
    while (this.examined < this.files.length) {
      const source = this.files[this.examined++]!;
      const key = importedKey(path.resolve(this.root, source.path));
      if (!this.hostPaths.has(key)) this.hostPaths.set(key, source);
      if (key === target) return source;
    }
    return null;
  }

  /** Preserve interleaving and duplicates: the first match wins unversioned;
   * versioned selection can replace one side until it has both. */
  *pairCandidates(base: string, view: string): Iterable<SourceFileAdmission> {
    const known = [...(this.templates.get(base) ?? []), ...(this.templates.get(view) ?? [])];
    for (const index of known.sort((a, b) => a - b)) yield this.files[index]!;
    // Let the caller's stopping rule decide how far the first search must go.
    while (this.nextTemplate < this.files.length) {
      const index = this.nextTemplate++;
      const source = this.files[index]!;
      if (source.language !== SourceLanguage.Html || source.role !== SourceFileRole.Template) continue;
      const key = this.pairKey(source.path);
      const entries = this.templates.get(key);
      if (entries) entries.push(index);
      else this.templates.set(key, [index]);
      if (key === base || key === view) yield source;
    }
  }

  pairKey(file: string): string {
    const absolute = path.isAbsolute(file) ? file : path.resolve(this.root ?? '', file);
    const normalized = path.resolve(absolute).replace(/\\/g, '/');
    return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase();
  }

  /** Relative template imports are case-sensitive. Admission order wins, not extension or candidate order. */
  moduleKey(candidates: ReadonlySet<string>): string | null {
    let first = this.files.length;
    for (const key of candidates) first = Math.min(first, this.modules.get(key) ?? first);
    if (first < this.files.length) return this.files[first]!.path;
    while (this.nextModule < this.files.length) {
      const index = this.nextModule++;
      const source = this.files[index]!;
      const key = normalizeProjectModulePath(source.path);
      if (!this.modules.has(key)) this.modules.set(key, index);
      if (candidates.has(key)) return source.path;
    }
    return null;
  }
}

function importedKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function normalizeProjectModulePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Source-local recognition contexts for graph-linked modules inside one project pass. */
export class ResourceRecognitionContextIndex {
  private admissions?: ResourceSourceIndex;

  forAdmissions(root: string | null, files: readonly SourceFileAdmission[]): ResourceSourceIndex {
    if (this.admissions?.files !== files || this.admissions.root !== root) {
      this.admissions = new ResourceSourceIndex(root, files);
    }
    return this.admissions;
  }

  private readonly byModuleKey = new Map<string, ResourceRecognitionContext>();
  private readonly bySourceFileName = new Map<string, ResourceRecognitionContext>();

  /** Admit one evaluated source context into the lookup index. */
  add(context: ResourceRecognitionContext): void {
    this.byModuleKey.set(normalizeModuleKey(context.moduleKey), context);
    this.bySourceFileName.set(normalizeModuleKey(context.sourceFile.fileName), context);
  }

  /** Read the context that owns a parsed source file. */
  readSourceFileContext(sourceFile: ts.SourceFile): ResourceRecognitionContext | null {
    return this.bySourceFileName.get(normalizeModuleKey(sourceFile.fileName)) ?? null;
  }

  /** Read the context that owns an arbitrary syntax node. */
  readNodeContext(node: ts.Node | null | undefined): ResourceRecognitionContext | null {
    return node == null ? null : this.readSourceFileContext(node.getSourceFile());
  }

  /** Read a context by evaluator module key. */
  readModuleContext(moduleKey: string): ResourceRecognitionContext | null {
    return this.byModuleKey.get(normalizeModuleKey(moduleKey)) ?? null;
  }
}

/** Inputs shared by resource recognizers for one evaluated source module. */
export class ResourceRecognitionContext {
  readonly sourceIndex: ResourceSourceIndex;
  private named?: readonly ResourceRecognitionObservation[];
  private namedByDeclaration?: Map<number, ResourceRecognitionObservation[]>;
  private subclasses?: Map<ts.ClassLikeDeclarationBase, ts.ClassDeclaration[]>;
  readonly frameworkObservations: SemanticFrameworkObservation[] = [];
  readonly watchInheritance: SemanticFrameworkRule['state'];
  readonly metadataOwner: string | null;
  /** Generic TypeScript expression reader for this module evaluation. */
  readonly expressionReader: StaticEvaluationExpressionReader;
  readonly exportedClassesOnly: boolean;
  readonly conventionExport: SemanticFrameworkRule['state'];
  readonly conventionStaticAu: SemanticFrameworkRule['state'];

  constructor(
    /** Parsed source file being inspected. */
    readonly sourceFile: ts.SourceFile,
    /** Module key used by the static evaluator and kernel local handles. */
    readonly moduleKey: string,
    /** Source-file address admitted by boot or host setup. */
    readonly sourceFileAddressHandle: AddressHandle,
    /** Boot project frame that owns the admitted source address. */
    readonly projectKey: string,
    /** Static evaluator result for the same source file. */
    readonly evaluation: StaticModuleEvaluationResult,
    /** Current TypeChecker epoch for the project, when the caller needs runtime target types. */
    readonly typeSystem: TypeSystemProject | null = null,
    /** Project root used when a semantic read needs to join back to admitted non-TS assets. */
    readonly projectRootDir: string | null = null,
    /** Boot-admitted source files for this project, including HTML/CSS assets not parsed by TS evaluation. */
    readonly sourceFiles: readonly SourceFileAdmission[],
    /** Build-tool evidence proving that convention preprocessing applies to this source. */
    readonly conventionTransformEvidenceHandles: readonly EvidenceHandle[],
    /** Source-local contexts for graph-linked modules reached by the same project pass. */
    readonly contextIndex: ResourceRecognitionContextIndex | null = null,
    /** Build providers can require both the component and its template to match a loader. */
    readonly pairedConventionEvidence: (template: SourceFileAdmission) => readonly EvidenceHandle[] = () => conventionTransformEvidenceHandles,
    providerExportedClassesOnly = false,
    /** Only rules reached through the selected conventions transform for this source. */
    conventionRules: readonly SemanticFrameworkRule[] = [],
    readonly templatePackageExports?: (template: SourceFileAdmission, specifier: string, aliased: boolean) => HtmlPackageExports | null,
    readonly metadata?: ResourceMetadataSelection,
    /** File-pair probes belong to this recognition pass, not a reused checker generation. */
    readonly pairingHost?: Pick<SemanticRuntimeProjectInputHost, 'fileExists'>,
  ) {
    this.sourceIndex = contextIndex?.forAdmissions(projectRootDir, sourceFiles)
      ?? new ResourceSourceIndex(projectRootDir, sourceFiles);
    this.metadataOwner = metadata?.metadataOwner ?? null;
    this.watchInheritance = metadata?.watchInheritance ?? 'unknown';
    this.conventionExport = conventionRules.find(rule => rule.id === 'conventions-export')?.state ?? 'unknown';
    this.conventionStaticAu = conventionRules.find(rule => rule.id === 'conventions-static-au')?.state ?? 'unknown';
    this.exportedClassesOnly = providerExportedClassesOnly || this.conventionExport === 'enabled';
    this.expressionReader = new ResourceExpressionReader(
      evaluation.environment,
      moduleKey,
      evaluation.policy,
      evaluation.runtimeHost,
    );
  }

  /** Read the owner module environment for a syntax node when the source file is admitted by this pass. */
  readAdmittedNodeContext(node: ts.Node | null | undefined): ResourceRecognitionContext | null {
    if (node == null) {
      return this;
    }
    if (node.getSourceFile() === this.sourceFile) {
      return this;
    }
    return this.contextIndex?.readNodeContext(node) ?? null;
  }

  /** A subclass can ask for its base's declarations before the base module
   * is materialized. Share the same recognizer output in either visit order. */
  readNamedResources(): readonly ResourceRecognitionObservation[] {
    return this.named ??= new NamedResourceRecognizer().recognize(this);
  }

  /** Group only declarations from this source. Checker and evaluator nodes
   * can be different parses of the same captured file. */
  resourceDeclarations(owner: ts.ClassLikeDeclarationBase): readonly ResourceRecognitionObservation[] {
    if (!this.namedByDeclaration) {
      this.namedByDeclaration = new Map();
      for (const candidate of this.readNamedResources()) {
        const declaration = candidate.definition?.target?.declarationNode;
        if (!declaration || declaration.getSourceFile().fileName !== this.sourceFile.fileName) continue;
        const list = this.namedByDeclaration.get(declaration.pos);
        if (list) list.push(candidate);
        else this.namedByDeclaration.set(declaration.pos, [candidate]);
      }
    }
    return this.namedByDeclaration.get(owner.pos) ?? [];
  }

  /** Only module-level classes with a direct base provide an unconditional
   * lexical order. Never use traversal order across files or calls to mixins. */
  earlierSiblings(base: ts.ClassLikeDeclarationBase, target: ts.ClassLikeDeclarationBase): readonly ts.ClassDeclaration[] {
    if (!this.typeSystem || !ts.isClassDeclaration(target) || target.parent !== this.sourceFile
      || !ts.getDecorators(target)?.length) return [];
    if (!this.subclasses) {
      this.subclasses = new Map();
      for (const statement of this.sourceFile.statements) {
        if (!ts.isClassDeclaration(statement)) continue;
        const parent = statement.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        if (!parent || !ts.isIdentifier(parent.expression)) continue;
        const declaration = this.typeSystem.readClassPrototypeChain(statement)[1];
        if (!declaration) continue;
        const siblings = this.subclasses.get(declaration);
        if (siblings) siblings.push(statement);
        else this.subclasses.set(declaration, [statement]);
      }
    }
    const siblings = this.subclasses.get(base);
    const at = siblings?.indexOf(target) ?? -1;
    return siblings && at > 0 ? siblings.slice(0, at) : [];
  }

  /** Use the owner module environment for a syntax node, falling back to this context for value reads only. */
  readNodeContext(node: ts.Node | null | undefined): ResourceRecognitionContext {
    return this.contextIndex?.readNodeContext(node) ?? this;
  }
}

/** Replaying a static $au initializer reconstructs the object before later
 * module writes. Use the evaluated class slot for the exact owning declaration
 * so header recognition and field convergence observe the same metadata. */
class ResourceExpressionReader extends StaticEvaluationExpressionReader {
  override evaluateExpression(expression: ts.Expression): EvaluationRead<EvaluationValue> {
    const member = expression.parent;
    if (member != null && ts.isPropertyDeclaration(member) && member.initializer === expression
      && hasStaticModifier(member) && staticClassMemberName(member, this.environment) === '$au'
      && ts.isClassDeclaration(member.parent) && member.parent.name) {
      const owner = this.environment.readValue(member.parent.name.text);
      if (owner?.kind === EvaluationValueKind.Class && owner.declaration === member.parent) {
        const read = readStaticValueProperty(owner, '$au', expression);
        // Field projection can keep a candidate alongside its uncertainty.
        // Unlike execution, it need not discard all facts when the metadata
        // factory has an unrelated open effect.
        const value = read.kind === StaticValueMemberReadKind.Value || (read.kind === StaticValueMemberReadKind.Candidate
          && owner.properties.get('$au')?.state === EvaluationObjectPropertyState.Closed)
          ? read.value : null;
        return new EvaluationRead(value, expression, read.openSeams);
      }
    }
    return super.evaluateExpression(expression);
  }
}
