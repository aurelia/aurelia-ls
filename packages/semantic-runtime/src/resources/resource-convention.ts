import path from 'node:path';
import ts from 'typescript';
import { camelCase, kebabCase } from '../strings.js';
import { hasStaticModifier } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { ProjectBootFrame, SourceFileAdmission } from '../boot/frames.js';
import {
  SourceFileRole,
  SourceLanguage,
} from '../kernel/address.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import type { ResourceDefinitionHeaderEmission } from './resource-definition-header-emission.js';
import { RESOURCE_DECORATOR_KIND, readStaticAuInitializer } from './resource-field-readers.js';
import { CustomElementTemplateModuleRole } from './custom-element-definition.js';
import type { FullResourceDefinition } from './resource-definition.js';
import { resourceTargetClassLikeNode, type ResourceRecognitionObservation } from './resource-observation.js';
import { ResourceDependencyReference } from './resource-reference.js';
import {
  ResourceCarrierKind,
  ResourceDefinitionKind,
  type NamedResourceDefinitionKind,
} from './resource-kind.js';

type ConventionalResourceKind = NamedResourceDefinitionKind;

const resourceClassSuffixes = new Map<string, ConventionalResourceKind>([
  ['CustomElement', ResourceDefinitionKind.CustomElement],
  ['CustomAttribute', ResourceDefinitionKind.CustomAttribute],
  ['TemplateController', ResourceDefinitionKind.TemplateController],
  ['ValueConverter', ResourceDefinitionKind.ValueConverter],
  ['BindingBehavior', ResourceDefinitionKind.BindingBehavior],
  ['BindingCommand', ResourceDefinitionKind.BindingCommand],
]);

const htmlTemplateExtension = '.html';

export class ResourceNameConvention {
  constructor(
    readonly name: string,
    readonly resourceKind: ConventionalResourceKind,
  ) {}
}

/** Mirrors @aurelia/plugin-conventions nameConvention(className). */
export function readResourceNameConvention(className: string): ResourceNameConvention | null {
  const match = /^(.+?)(CustomElement|CustomAttribute|ValueConverter|BindingBehavior|BindingCommand|TemplateController)?$/.exec(className);
  if (match == null) {
    return null;
  }
  const bareName = match[1];
  if (bareName == null || bareName.length === 0) {
    return null;
  }
  const suffix = match[2] ?? 'CustomElement';
  const resourceKind = resourceClassSuffixes.get(suffix);
  if (resourceKind == null) {
    return null;
  }
  return new ResourceNameConvention(
    resourceKind === ResourceDefinitionKind.ValueConverter || resourceKind === ResourceDefinitionKind.BindingBehavior
      ? camelCase(bareName)
      : kebabCase(bareName),
    resourceKind,
  );
}

/** Mirrors @aurelia/plugin-conventions resourceName(filePath). */
export function conventionalResourceNameForFilePath(filePath: string): string {
  const parsed = path.posix.parse(normalizeProjectPath(filePath));
  const name = parsed.name === 'index' ? path.posix.basename(parsed.dir) : parsed.name;
  return kebabCase(name);
}

export function isConventionResourceNameCompatible(
  conventionName: string,
  fileResourceName: string,
): boolean {
  return conventionName.replace(/-/g, '') === fileResourceName.replace(/-/g, '');
}

export function readConventionalTemplateAdmission(
  context: ResourceRecognitionContext,
  classNode: ts.ClassLikeDeclarationBase | null,
): SourceFileAdmission | null {
  if (classNode?.name == null || !conventionProcessesClass(context, classNode)) {
    return null;
  }
  if (!matchesConventionElement(context, classNode.name)) return null;
  if (context.conventionStaticAu === 'disabled' && hasIncidentalAuText(classNode)) return null;
  if (context.conventionExport !== 'unknown') {
    const selected = competingPair(context, matchingElements(context));
    if (selected !== undefined && selected !== classNode) return null;
  }
  return conventionTemplatePair(context);
}

function matchesConventionElement(context: ResourceRecognitionContext, name: ts.Identifier): boolean {
  const convention = readResourceNameConvention(name.text);
  return convention?.resourceKind === ResourceDefinitionKind.CustomElement
    && isConventionResourceNameCompatible(convention.name, conventionalResourceNameForFilePath(context.moduleKey));
}

function concreteClasses(file: ts.SourceFile): ts.ClassDeclaration[] {
  return file.statements.filter(ts.isClassDeclaration).filter(declaration =>
    !ts.getModifiers(declaration)?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword));
}

function matchingElements(context: ResourceRecognitionContext, classes = concreteClasses(context.sourceFile)) {
  return classes.filter(declaration => declaration.name != null && matchesConventionElement(context, declaration.name));
}

// preprocessResource collects a single implicitElement in statement order.
// The last eligible class wins. Limit this proof to plain competing classes:
// decorators and $au rewrites can independently change the transform.
// undefined = not this case; null = no eligible export and the transform rejects.
function competingPair(context: ResourceRecognitionContext, owners: readonly ts.ClassDeclaration[]): ts.ClassDeclaration | null | undefined {
  if (owners.length < 2 || context.conventionExport === 'unknown'
    || owners.some(owner => ts.getDecorators(owner)?.length || owner.getFullText().includes('$au'))) return undefined;
  return owners.findLast(owner => conventionProcessesClass(context, owner)) ?? null;
}

/**
 * RC.0/1 preprocess-resource.modifyResource tests the whole class statement (including
 * leading comments) for "$au". Its transformer only rewrites a real static identifier
 * property. With incidental text it neither rewrites the object nor adds @customElement.
 */
function hasIncidentalAuText(declaration: ts.ClassLikeDeclarationBase): boolean {
  return declaration.getFullText().includes('$au') && !declaration.members.some(member =>
    ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === '$au'
    && hasStaticModifier(member));
}

export function hasConventionalTemplatePair(
  context: ResourceRecognitionContext,
  classNode: ts.ClassLikeDeclarationBase,
): boolean {
  return readConventionalTemplateAdmission(context, classNode) != null;
}

/**
 * Which decorator does preprocess-resource.collectClassDecorators actually see?
 * This is a transform spelling check, not a way of establishing decorator identity.
 * A real imported alias can be invisible to this pass and still write metadata.
 */
export function conventionDecorator(declaration: ts.ClassDeclaration): ts.Decorator | undefined {
  return ts.getDecorators(declaration)?.find(({ expression }) => {
    const called = ts.isCallExpression(expression);
    const name = called ? expression.expression : expression;
    if (!ts.isIdentifier(name)) return false;
    return name.text === 'noView' || called && (name.text === 'inlineView'
      || name.text !== 'attributePattern' && RESOURCE_DECORATOR_KIND.has(name.text));
  });
}

/**
 * The conventions transform appends in-file resource classes to the paired component's
 * HTML dependencies, in statement order. Spend the recognized carriers, not every class
 * with a suggestive suffix. The class's registration and its metadata need not share a carrier.
 */
export function readConventionLocalDependencies(
  context: ResourceRecognitionContext,
  observations: readonly ResourceRecognitionObservation[],
  headers: readonly ResourceDefinitionHeaderEmission[],
): readonly ResourceDependencyReference[] {
  if (!context.conventionTransformEvidenceHandles.length) return [];
  const dependencies: ResourceDependencyReference[] = [];
  for (const header of headers) {
    const target = header.targetReference;
    if (target?.localName == null
      || header.resourceKind === ResourceDefinitionKind.CustomElement
      || header.resourceKind === ResourceDefinitionKind.AttributePattern) continue;
    const observation = observations[header.observationIndex];
    if (observation?.carrierKind !== ResourceCarrierKind.Convention
      && observation?.carrierKind !== ResourceCarrierKind.Decorator) continue;
    const declaration = resourceTargetClassLikeNode(observation.definition?.target ?? null);
    if (declaration == null || !ts.isClassDeclaration(declaration) || declaration.parent !== context.sourceFile
      || declaration.name?.text !== target.localName) continue;
    if (!conventionProcessesClass(context, declaration)) continue;
    if (observation.carrierKind === ResourceCarrierKind.Decorator) {
      if (observation.sourceNode !== conventionDecorator(declaration)) continue;
      const convention = readResourceNameConvention(target.localName);
      if (convention != null && isConventionResourceNameCompatible(
        convention.name, conventionalResourceNameForFilePath(context.moduleKey),
      )) continue;
    }
    dependencies.push(new ResourceDependencyReference(target.identityHandle, target.localName, context.moduleKey, target.localName));
  }
  return dependencies;
}

/** Class eligibility for convention-derived metadata only. Authored decorators and static definitions stand independently. */
export function conventionProcessesClass(
  context: ResourceRecognitionContext,
  declaration: ts.ClassLikeDeclarationBase,
): boolean {
  if (!context.exportedClassesOnly) return true;
  if (!ts.isClassDeclaration(declaration) || declaration.parent !== context.sourceFile || declaration.name == null) return false;
  return isExportedClass(declaration);
}

export function isExportedClass(declaration: ts.ClassDeclaration): boolean {
  if (declaration.name == null) return false;
  const name = declaration.name.text;
  if (ts.getModifiers(declaration)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) return true;
  return declaration.getSourceFile().statements.some(statement => {
    if (ts.isExportAssignment(statement)) {
      return !statement.isExportEquals && ts.isIdentifier(statement.expression) && statement.expression.text === name;
    }
    return ts.isExportDeclaration(statement) && statement.moduleSpecifier == null
      && statement.exportClause != null && ts.isNamedExports(statement.exportClause)
      && statement.exportClause.elements.some(entry => (entry.propertyName ?? entry.name).text === name);
  });
}

/** Explain differences only at a proven transform site. Accepted local dependencies
 * come from the converged paired definition, never a project-wide suffix search. */
export function conventionVersionObservations(
  context: ResourceRecognitionContext,
  definitions: readonly FullResourceDefinition[],
): SemanticFrameworkObservation[] {
  const { conventionExport, conventionStaticAu, sourceFile } = context;
  if (conventionExport === 'unknown' && conventionStaticAu === 'unknown') return [];
  const classes = concreteClasses(sourceFile);
  const owners = matchingElements(context, classes);
  const privateClasses = conventionExport === 'unknown' ? [] : classes.filter(declaration => !isExportedClass(declaration));
  const selected = competingPair(context, owners);
  const owner = selected === undefined ? owners[0] : selected;
  const incidental = owner && conventionStaticAu !== 'unknown' && hasIncidentalAuText(owner);
  if (!incidental && !privateClasses.length) return [];
  const filePath = path.resolve(context.projectRootDir ?? '', sourceFile.fileName);
  const rows: SemanticFrameworkObservation[] = [];
  const observe = (rule: 'conventions-export' | 'conventions-static-au', at: ts.Identifier, value: string, message: string) =>
    rows.push({ rule, filePath, start: at.getStart(sourceFile), end: at.end, state: 'known', value, message });

  const pair = owners.length === 0 ? null : conventionTemplatePair(context);
  if (pair == null) {
    // A non-element suffix can synthesize a decorator even if this file
    // has no paired component. Do not equate that with app registration.
    if (!context.conventionTransformEvidenceHandles.length) return [];
    for (const peer of privateClasses) {
      if (!peer.name || ts.getDecorators(peer)?.length || readStaticAuInitializer(peer) != null) continue;
      const name = peer.name.text;
      const convention = readResourceNameConvention(name);
      if (!convention || convention.resourceKind === ResourceDefinitionKind.CustomElement) continue;
      const found = definitions.some(definition => definition.target.localName === name);
      if (context.exportedClassesOnly && !found) {
        observe('conventions-export', peer.name, 'not-decorated',
          `The transform does not decorate private ${peer.name.text} by convention.`);
      } else if (!context.exportedClassesOnly && found) {
        observe('conventions-export', peer.name, 'decorated',
          `The transform decorates private ${peer.name.text} as "${convention.name}". This does not establish registration.`);
      }
    }
    return rows;
  }
  if (!context.pairedConventionEvidence(pair).length) return [];
  if (owners.length > 1) {
    if (selected === undefined) return [];
    const anchor = owners.findLast(candidate => !isExportedClass(candidate))?.name;
    if (anchor && selected?.name) {
      observe('conventions-export', anchor, 'paired:' + selected.name.text,
        `Of the matching classes, ${selected.name.text} is the last eligible to receive ${path.basename(pair.path)}.`);
    } else if (anchor) {
      observe('conventions-export', anchor, 'missing-export',
        `The transform rejects this module because none of the matching classes is exported.`);
    }
  }
  if (!owner?.name) return rows;
  const name = owner.name.text;
  if (owners.length === 1 && privateClasses.includes(owner)) {
    if (context.exportedClassesOnly) {
      observe('conventions-export', owner.name, 'missing-export',
        `The conventions transform rejects the private paired component ${name}. Check how it should be registered before changing exports.`);
      return rows;
    }
    observe('conventions-export', owner.name, 'private-accepted',
      `The conventions transform accepts the private paired component ${name}.`);
  }
  // Neither an explicit object definition nor a static $au merge appends the in-file list.
  if (readStaticAuInitializer(owner) != null) return rows;
  const decorator = conventionDecorator(owner)?.expression;
  if (decorator != null && !(ts.isCallExpression(decorator) && ts.isIdentifier(decorator.expression)
    && decorator.expression.text === 'customElement' && decorator.arguments.length === 1
    && ts.isStringLiteral(decorator.arguments[0]!))) return rows;
  const paired = definitions.find(definition => definition.type === ResourceDefinitionKind.CustomElement
    && definition.target.localName === name && definition.template?.moduleRole === CustomElementTemplateModuleRole.DefinitionModule);
  if (incidental) {
    if (conventionStaticAu === 'disabled') {
      observe('conventions-static-au', owner.name, 'not-paired',
        `The conventions transform mistakes $au text in ${name} for a static definition and does not attach ${path.basename(pair.path)}.`);
    } else if (paired != null) {
      observe('conventions-static-au', owner.name, 'paired',
        `The conventions transform ignores incidental $au text and pairs ${name} with ${path.basename(pair.path)}.`);
    }
  }
  if (paired?.type !== ResourceDefinitionKind.CustomElement || conventionExport === 'unknown') return rows;
  // modifyResource moves a component receiving local dependencies to EOF.
  // An eager read now precedes the class; export { Owner as default } is a
  // live binding and not such a read. Do not prescribe exporting the peer.
  const eagerDefault = sourceFile.statements.some(statement => ts.isExportAssignment(statement)
    && !statement.isExportEquals && ts.isIdentifier(statement.expression) && statement.expression.text === name
    && statement.pos >= owner.end);
  for (const peer of privateClasses) {
    if (peer.name == null || peer === owner) continue;
    const convention = readResourceNameConvention(peer.name.text);
    if (convention == null) continue;
    const local = peer.name.text;
    const decorated = conventionDecorator(peer) != null;
    if (decorated) {
      if (isConventionResourceNameCompatible(convention.name, conventionalResourceNameForFilePath(context.moduleKey))
        || !definitions.some(definition => definition.target.localName === local
          && definition.type !== ResourceDefinitionKind.CustomElement
          && definition.type !== ResourceDefinitionKind.AttributePattern)) continue;
    } else if (convention.resourceKind === ResourceDefinitionKind.CustomElement) continue;
    if (context.exportedClassesOnly) {
      observe('conventions-export', peer.name, 'skipped', decorated || readStaticAuInitializer(peer) != null
        ? `${local} keeps its authored metadata, but the conventions transform does not add it to ${name}.`
        : `The conventions transform skips private ${local} as an in-file dependency of ${name}.`);
    } else if (paired.dependencies.some(dep => dep.localName === local && dep.moduleKey === context.moduleKey)) {
      observe('conventions-export', peer.name, 'included',
        `The conventions transform adds private ${local} as an in-file dependency of ${name}.`
          + (eagerDefault ? ` Moving ${name} to the end of the module can make export default ${name} read it before initialization. Check the emitted order.` : ''));
    }
  }
  return rows;
}

function conventionTemplatePair(context: ResourceRecognitionContext): SourceFileAdmission | null {
  const normalized = normalizeProjectPath(context.moduleKey);
  const extension = path.posix.extname(normalized);
  const withoutExtension = extension.length === 0
    ? normalized
    : normalized.slice(0, -extension.length);
  const base = normalizedAbsoluteProjectPath(context.projectRootDir, `${withoutExtension}${htmlTemplateExtension}`);
  const view = normalizedAbsoluteProjectPath(context.projectRootDir, `${withoutExtension}-view${htmlTemplateExtension}`);
  const versioned = context.conventionExport !== 'unknown' || context.conventionStaticAu !== 'unknown';
  let primary: SourceFileAdmission | null = null;
  let override: SourceFileAdmission | null = null;
  for (const source of context.sourceFiles) {
    if (source.language !== SourceLanguage.Html || source.role !== SourceFileRole.Template) continue;
    const candidate = normalizedAbsoluteProjectPath(context.projectRootDir, source.path);
    if (candidate === base) primary = source;
    else if (candidate === view) override = source;
    else continue;
    if (!versioned) return source;
    if (primary != null && override != null) break;
  }
  const project = context.typeSystem?.project;
  return versioned && project ? selectHtmlPair(project, withoutExtension, primary, override) : primary;
}

/** A single Vite command can pair a component even if the unqualified
 * project cannot publish that component. Claim only the uncomplicated
 * single-export case common to the supported preprocessing revisions. */
export function commandTemplatePair(project: ProjectBootFrame, source: ts.SourceFile): SourceFileAdmission | null {
  const name = conventionalResourceNameForFilePath(source.fileName);
  const owners = concreteClasses(source).filter(candidate => {
    const convention = candidate.name && readResourceNameConvention(candidate.name.text);
    return convention?.resourceKind === ResourceDefinitionKind.CustomElement
      && isConventionResourceNameCompatible(convention.name, name);
  });
  const owner = owners[0];
  if (!owner || owners.length !== 1 || !isExportedClass(owner) || ts.getDecorators(owner)?.length
    || owner.getFullText().includes('$au')) return null;
  const stem = source.fileName.slice(0, -path.extname(source.fileName).length);
  const html = (path: string) => {
    const admitted = project.sourceOwnership.admissionForHostPath(path);
    return admitted?.role === SourceFileRole.Template ? admitted : null;
  };
  return selectHtmlPair(project, stem, html(stem + '.html'), html(stem + '-view.html'));
}

const laterExtensions = ['.jade', '.md', '.pug', '.slim', '.slm'];

function selectHtmlPair(
  project: ProjectBootFrame,
  withoutExtension: string,
  primary: SourceFileAdmission | null,
  override: SourceFileAdmission | null,
): SourceFileAdmission | null {
  // preprocess() probes a base template before considering a -view override.
  // Non-HTML competitors aren't boot template admissions. Read their existence
  // through the generation host so adding one invalidates a retained answer.
  const host = project.inputGeneration.host;
  const stem = path.resolve(project.rootDir, withoutExtension);
  if (!primary && !override) return null;
  const competingBase = host.fileExists(stem + '.haml');
  if (override) {
    const hasBase = primary || competingBase || laterExtensions.some(ext => host.fileExists(stem + ext));
    return hasBase && !host.fileExists(stem + '-view.haml') ? override : null;
  }
  if (competingBase || host.fileExists(stem + '-view.haml') || laterExtensions.some(ext => host.fileExists(stem + '-view' + ext))) return null;
  return primary;
}

function normalizedAbsoluteProjectPath(projectRootDir: string | null, filePath: string): string {
  const absolute = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(projectRootDir ?? '', filePath);
  const normalized = normalizeProjectPath(path.resolve(absolute));
  return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase();
}

function normalizeProjectPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}
