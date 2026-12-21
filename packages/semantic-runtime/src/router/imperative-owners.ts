import path from 'node:path';
import ts from 'typescript';

import { isHostPathWithin } from '../boot/host-files.js';
import { projectSourceAdmissionHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { StaticProjectEvaluationSourceOriginKind } from '../evaluation/project-evaluation.js';
import { readDeclarationLocalName, hasStaticModifier, readPropertyName } from '../evaluation/ts-syntax.js';
import { inferSourceFileRole } from '../kernel/source-classification.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { SourceFileRole } from '../kernel/address.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import type { ImperativeNavigationSource, ImperativeOwner } from './imperative-types.js';

export function imperativeSource(node: ts.Node): ImperativeNavigationSource {
  const file = node.getSourceFile();
  return { filePath: path.resolve(file.fileName), start: node.getStart(file), end: node.end };
}

/** Iterate admitted app sources, not the checker's external graph or the evaluator's executed calls.
 * A method body can be relevant even though it has never run. Select its owning configured checker. */
export function imperativeSources(
  app: Pick<AureliaAppWorldProjectEmission, 'project' | 'typeSystem' | 'evaluation'>,
): readonly ts.SourceFile[] {
  const scripts = new Map<string, ts.SourceFile>();
  const entries = new Set<string>();
  for (const source of app.project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const file = projectSourceAdmissionHostPath(app.project, source);
    const owner = app.typeSystem.forSourceFile(file);
    const script = owner.readProjectEditableProgramSourceFileByHostPath(file);
    if (script == null || script.isDeclarationFile || !owner.isProjectDiagnosticSourceFile(script)) continue;
    entries.add(source.path);
    scripts.set(canonicalTypeSystemPath(file), script);
  }
  // An imported workspace module can participate in two projects without being a
  // boot-owned file of either. Only follow the app's recorded runtime graph, and
  // never turn a linked package or an excluded generated tree into an app source.
  for (const source of app.evaluation.readEvaluatedSources()) {
    const file = source.sourceFile.fileName;
    if (source.packageOrigin != null || !isHostPathWithin(file, app.project.workspaceRootDir)
      || (isHostPathWithin(file, app.project.rootDir) && !app.project.authoredSources.contains(file))
      || inferSourceFileRole(path.relative(app.project.workspaceRootDir, file)) !== SourceFileRole.AppSource
      || !source.origins.some(origin => origin.kind === StaticProjectEvaluationSourceOriginKind.ModuleGraphDependency
        && origin.entrySourcePath != null && entries.has(origin.entrySourcePath))) continue;
    const key = canonicalTypeSystemPath(file);
    if (scripts.has(key)) continue;
    const script = app.typeSystem.forSourceFile(file).readProgramSourceFileByHostPath(file);
    if (script != null && !script.isDeclarationFile) scripts.set(key, script);
  }
  return [...scripts.values()];
}

export function imperativeOwnerClasses(
  app: AureliaAppWorldProjectEmission,
  sources = imperativeSources(app),
  signal?: AbortSignal,
): readonly ts.ClassLikeDeclarationBase[] {
  const classes: ts.ClassLikeDeclarationBase[] = [];
  function visit(node: ts.Node): void {
    if (ts.isClassLike(node)) classes.push(node);
    ts.forEachChild(node, visit);
  }
  for (const script of sources) {
    signal?.throwIfAborted();
    visit(script);
  }
  return classes;
}

/** Reuse source admissions and the class traversal across the call and
 * lifecycle reads of a single captured application. */
export function navigationProgram(app: AureliaAppWorldProjectEmission, signal?: AbortSignal) {
  const sources = imperativeSources(app);
  return { sources, classes: imperativeOwnerClasses(app, sources, signal) };
}
export type NavigationProgram = ReturnType<typeof navigationProgram>;

/** Same target identity as the route table. A class name alone, including a nested shadow,
 * does not establish an authored component in another module or lexical scope. */
export function imperativeOwner(
  app: AureliaAppWorldProjectEmission,
  declaration: ts.ClassLikeDeclarationBase,
): ImperativeOwner {
  const types = app.typeSystem.forSourceFile(declaration.getSourceFile().fileName);
  const local = readDeclarationLocalName(declaration);
  const topLevel = ts.isSourceFile(declaration.parent)
    || (ts.isVariableDeclaration(declaration.parent) && ts.isVariableDeclarationList(declaration.parent.parent)
      && ts.isVariableStatement(declaration.parent.parent.parent)
      && ts.isSourceFile(declaration.parent.parent.parent.parent));
  const carrier = ts.isClassExpression(declaration) && ts.isCallExpression(declaration.parent)
    && declaration.parent.arguments[1] === declaration ? declaration.parent : null;
  const resource = carrier != null ? app.resourceIndex.lookupByCarrierNode(types.readEvaluatedNode(carrier))
    : topLevel ? app.resourceIndex.lookupByTypeScriptDeclaration(types, declaration) : null;
  const element = resource?.type === ResourceDefinitionKind.CustomElement ? resource : null;
  const variable = carrier != null && ts.isVariableDeclaration(carrier.parent) ? carrier.parent.name : null;
  return {
    ownerIdentity: element?.target.identityHandle ?? null,
    ownerName: local ?? (variable != null && ts.isIdentifier(variable) ? variable.text : null) ?? element?.name ?? null,
    ownerSource: imperativeSource(declaration.name ?? variable ?? declaration),
  };
}

/** An override can still invoke its parent implementation. Keep the parent
 * site for every class that can reach it via super, including method values. */
function retainParentReferences(declaration: ts.ClassLikeDeclarationBase, overridden: Set<string>): void {
  if (overridden.size === 0) return;
  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
      overridden.delete(node.name.text);
    } else if (ts.isElementAccessExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
      if (ts.isStringLiteralLike(node.argumentExpression)) overridden.delete(node.argumentExpression.text);
      else overridden.clear();
    }
    if (overridden.size > 0) ts.forEachChild(node, visit);
  }
  visit(declaration);
}

/** One inherited method can run with several component instances. Do not copy
 * the base call into a subclass that supplies a different implementation. */
export function createImperativeOwnerReader(
  app: AureliaAppWorldProjectEmission,
  classes = imperativeOwnerClasses(app),
) {
  const fallback: ImperativeOwner = { ownerIdentity: null, ownerName: null, ownerSource: null };
  const owners = new Map<ts.ClassLikeDeclarationBase, ImperativeOwner>();
  const inherited = new Map<ts.ClassLikeDeclarationBase, Array<{
    owner: ImperativeOwner;
    overridden: Set<string>;
  }>>();
  for (const component of classes) {
    const owner = imperativeOwner(app, component);
    owners.set(component, owner);
    if (owner.ownerIdentity == null || component.heritageClauses == null) continue;
    const types = app.typeSystem.forSourceFile(component.getSourceFile().fileName);
    const overridden = new Set<string>();
    const instanceFields = new Set<string>();
    for (const base of types.readClassPrototypeChain(component)) {
      if (base !== component) {
        const list = inherited.get(base) ?? [];
        const receiverOverride = base.members.some(member => {
          if (hasStaticModifier(member)) return false;
          if (ts.isConstructorDeclaration(member)) return member.parameters.some(parameter =>
            ts.isParameterPropertyDeclaration(parameter, member) && ts.isIdentifier(parameter.name)
            && instanceFields.has(parameter.name.text));
          if (!member.name || ts.isMethodDeclaration(member)) return false;
          const name = readPropertyName(member.name);
          return name != null && instanceFields.has(name);
        });
        list.push({ owner: receiverOverride ? { ...owner, receiverOverride } : owner, overridden: new Set(overridden) });
        inherited.set(base, list);
      }
      for (const member of base.members) {
        const name = member.name != null && !hasStaticModifier(member) ? readPropertyName(member.name) : null;
        if (name != null) {
          overridden.add(name);
          instanceFields.add(name);
        }
        if (ts.isConstructorDeclaration(member)) {
          for (const parameter of member.parameters) {
            if (ts.isParameterPropertyDeclaration(parameter, member) && ts.isIdentifier(parameter.name)) {
              instanceFields.add(parameter.name.text);
            }
          }
        }
      }
      retainParentReferences(base, overridden);
    }
  }
  return (node: ts.Node): readonly ImperativeOwner[] => {
    const member = ts.findAncestor(node, ancestor => ts.isClassElement(ancestor) && ts.isClassLike(ancestor.parent));
    if (member == null || !ts.isClassElement(member) || !ts.isClassLike(member.parent) || hasStaticModifier(member)) {
      return [fallback];
    }
    const owner = owners.get(member.parent);
    if (owner == null) return [fallback];
    const name = member.name == null ? null : readPropertyName(member.name);
    const derived = inherited.get(member.parent)?.flatMap(base =>
      name != null && base.overridden.has(name) ? [] : [base.owner]) ?? [];
    if (!derived.length) return [owner];
    return owner.ownerIdentity == null ? derived : [owner, ...derived];
  };
}
