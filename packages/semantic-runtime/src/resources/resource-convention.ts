import path from 'node:path';
import ts from 'typescript';
import { camelCase, kebabCase } from '../strings.js';
import type { SourceFileAdmission } from '../boot/frames.js';
import {
  SourceFileRole,
  SourceLanguage,
} from '../kernel/address.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import type { ResourceDefinitionHeaderEmission } from './resource-definition-header-emission.js';
import { RESOURCE_DECORATOR_KIND } from './resource-field-readers.js';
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
  const convention = readResourceNameConvention(classNode.name.text);
  if (
    convention == null
    || convention.resourceKind !== ResourceDefinitionKind.CustomElement
    || !isConventionResourceNameCompatible(convention.name, conventionalResourceNameForFilePath(context.moduleKey))
  ) {
    return null;
  }

  return findTemplateAdmission(context, conventionalTemplateCandidates(context.moduleKey));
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

function conventionalTemplateCandidates(moduleKey: string): readonly string[] {
  const normalized = normalizeProjectPath(moduleKey);
  const extension = path.posix.extname(normalized);
  const withoutExtension = extension.length === 0
    ? normalized
    : normalized.slice(0, -extension.length);
  return [
    `${withoutExtension}${htmlTemplateExtension}`,
    `${withoutExtension}-view${htmlTemplateExtension}`,
  ];
}

function findTemplateAdmission(
  context: ResourceRecognitionContext,
  candidates: readonly string[],
): SourceFileAdmission | null {
  const candidatePaths = new Set(candidates.map((candidate) => normalizedAbsoluteProjectPath(
    context.projectRootDir,
    candidate,
  )));
  return context.sourceFiles.find((source) =>
    candidatePaths.has(normalizedAbsoluteProjectPath(context.projectRootDir, source.path))
    && source.language === SourceLanguage.Html
    && source.role === SourceFileRole.Template
  ) ?? null;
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
