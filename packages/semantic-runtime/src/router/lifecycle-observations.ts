import path from 'node:path';
import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { hasStaticModifier, isNestedExecutionBoundary, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import { checkerRawTypeAssignable } from '../type-system/checker-type-assignability.js';
import {
  checkerDeclarationsAreReadonly, checkerDeclarationsVisibilityKind, declarationsForCheckerSymbol,
} from '../type-system/checker-member-surface.js';
import { CheckerTypeMemberVisibilityKind } from '../type-system/type-shape.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';
import { registeredRouterManifest, routerProviderProblem } from './imperative.js';
import { forEachGuardResult } from './imperative-guards.js';
import { NavigationImports, type NavigationImport } from './imperative-imports.js';
import { createImperativeOwnerReader, imperativeSource, type NavigationProgram } from './imperative-owners.js';
import { routerInterpretation } from './interpretation.js';
import type { RouterOptionsModel } from './model.js';
import { RouterProductDetails } from './product-details.js';
import { routeRuntimeContextsByComponentDefinition } from './route-topology-index.js';
import { routerViewModelHookKindForName, RouterViewModelHookKind } from './route-view-model-hook.js';

interface HookSites {
  veto: 'boolean' | 'possible' | null;
  writes: ts.Expression[];
  titleType: NavigationImport | null;
  titleAnnotation: ts.TypeNode | null;
}

/** JS entry evidence does not establish a declaration. Read the actual
 * member behind the annotation, not an arbitrary file next to the bundle.
 * A changed shape is a loss of proof, never selection of another release. */
function titleDeclarationProblem(
  types: TypeSystemProject, annotation: ts.TypeNode, manifest: string, writable: boolean, write: ts.Expression,
): string | null {
  const receiver = types.readProgramTypeFromTypeNode(annotation);
  const title = receiver && !receiver.isUnionOrIntersection() ? receiver.getProperty('title') : null;
  const members = declarationsForCheckerSymbol(title ?? null);
  const field = members.length === 1 ? members[0] : null;
  const owner = field && ts.isPropertyDeclaration(field) ? field.parent
    : field && ts.isParameter(field) && ts.isConstructorDeclaration(field.parent) ? field.parent.parent : null;
  if (!title || !field || !owner || !ts.isClassDeclaration(owner)
    || owner.name?.text !== 'RouteNode' || hasStaticModifier(field)
    || checkerDeclarationsVisibilityKind(members) !== CheckerTypeMemberVisibilityKind.Public
    || !isTypeSystemPathAtOrUnder(canonicalTypeSystemPath(field.getSourceFile().fileName),
      canonicalTypeSystemPath(path.dirname(manifest)))) {
    return 'Cannot verify a public RouteNode.title field in the resolved router declarations. Check the installed types.';
  }
  const checker = types.checker;
  const value = types.readProgramTypeOfSymbolAtLocation(title, field);
  if (!value || (value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
    || !checkerRawTypeAssignable(checker, checker.getStringType(), value)) {
    return 'The resolved RouteNode.title type does not confirm the published string title contract. Check the installed types.';
  }
  const readonly = checkerDeclarationsAreReadonly(members);
  const expectedReadonly = !writable;
  if (readonly !== expectedReadonly) {
    return 'The resolved RouteNode.title declaration is ' + (readonly ? 'readonly' : 'writable')
      + ', unlike the advertised release. Check the installed router types.';
  }
  if (writable && ts.isBinaryExpression(write.parent)) {
    // A patched string-only slot could accept a string but reject a callback.
    const assigned = types.readProgramTypeAtLocation(write.parent.right);
    if (!assigned || !checkerRawTypeAssignable(checker, assigned, value)) {
      return 'Cannot confirm this assignment against the resolved RouteNode.title type. Check the value and installed declarations.';
    }
  }
  return null;
}

// A plain JS assignment can work even when the RouteNode declaration is
// readonly. Only report a change to the typed contract, at an actual write
// through the next-node parameter, not another object with a title field.
function hookSites(
  types: TypeSystemProject, imports: NavigationImports, name: string,
  fn: ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression,
): HookSites {
  const unload = name === 'canUnload';
  const next = fn.parameters.filter(p => !ts.isIdentifier(p.name) || p.name.text !== 'this')[
    unload || name === 'unloading' ? 0 : 1
  ];
  const type = next?.type;
  const annotation = type && ts.isUnionTypeNode(type)
    ? type.types.filter(t => !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword)
      && t.kind !== ts.SyntaxKind.UndefinedKeyword)
    : type && [type];
  const binding = annotation?.length === 1 ? imports.type(annotation[0]!) : null;
  const sites: HookSites = {
    veto: null, writes: [], titleType: binding?.name === 'RouteNode' ? binding : null,
    titleAnnotation: annotation?.[0] ?? null,
  };
  if (fn.body == null) return sites;
  if (unload || name === 'canLoad') {
    forEachGuardResult(types, fn.body, result => {
      if (sites.veto === 'boolean') return;
      const returned = types.readProgramTypeAtLocation(result);
      if (!returned) return;
      const checker = types.checker;
      const value = checker.getAwaitedType(returned) ?? returned;
      if (!checkerRawTypeAssignable(checker, checker.getFalseType(), value)) return;
      // Some open types also accept false. Keep the existing possible
      // canUnload check, but don't infer a recovery edge from any/unknown.
      sites.veto = (value.isUnion() ? value.types : [value]).some(part =>
        (part.flags & ts.TypeFlags.BooleanLike) !== 0) ? 'boolean' : 'possible';
    });
  }
  if (!sites.titleType) return sites;
  function visit(node: ts.Node): void {
    if (isNestedExecutionBoundary(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left;
      if ((ts.isPropertyAccessExpression(left) && left.name.text === 'title')
        || (ts.isElementAccessExpression(left) && ts.isStringLiteralLike(left.argumentExpression) && left.argumentExpression.text === 'title')) {
        let target: ts.Expression = left.expression;
        while (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target)) target = target.expression;
        if (ts.isIdentifier(target) && types.readProgramSymbolAtLocation(target)?.valueDeclaration === next) sites.writes.push(left);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(fn.body);
  return sites;
}

/** Hook names are discovered on a routed instance. A class that is merely in
 * the project, implements IRouteViewModel or owns the app root is insufficient. */
export function routerLifecycleObservations(
  store: KernelStore, app: AureliaAppWorldProjectEmission, program: NavigationProgram, signal?: AbortSignal,
): readonly SemanticFrameworkObservation[] {
  const contexts = routeRuntimeContextsByComponentDefinition(app.routeContexts, app.routeRuntimeTopology);
  if (!app.routeRuntimeTopology.readRouteContexts().some(row => row.parent != null)) return [];
  const { classes } = program;
  const owners = createImperativeOwnerReader(app, classes);
  const imports = new NavigationImports(app.typeSystem);
  const providers = new Map<RouterOptionsModel, { problem: string | null; manifest: string | null }>();
  const observations: SemanticFrameworkObservation[] = [];
  for (const component of classes) {
    signal?.throwIfAborted();
    for (const member of component.members) {
      if (!member.name || hasStaticModifier(member) || (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)) continue;
      const name = readPropertyName(member.name);
      if (name == null || routerViewModelHookKindForName(name) !== RouterViewModelHookKind.Lifecycle) continue;
      const fn = ts.isPropertyDeclaration(member) && member.initializer ? unwrapExpression(member.initializer) : member;
      if (!(ts.isMethodDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !fn.body || fn.asteriskToken) continue;
      const placements = owners(member.name).flatMap(owner => owner.ownerIdentity == null ? [] : contexts.get(owner.ownerIdentity) ?? []);
      if (!placements.length) continue;
      const types = app.typeSystem.forSourceFile(member.getSourceFile().fileName);
      const sites = hookSites(types, imports, name, fn);
      if (!sites.veto && !sites.writes.length) continue;
      const refusals = new Set<RouterOptionsModel>();
      for (const context of placements) {
        if (context.parent == null || context.options?.productHandle == null) continue;
        const options = store.readProductDetail(RouterProductDetails.RouterOptions, context.options.productHandle);
        if (!options) continue;
        const rules = routerInterpretation(options.activeProfile);
        let provider = providers.get(options);
        if (!provider) {
          provider = {
            problem: options.registrationProblem ?? routerProviderProblem(app, options)
              ?? (rules == null ? 'No supported router version at this registration.' : null),
            manifest: registeredRouterManifest(app, options),
          };
          providers.set(options, provider);
        }
        const label = rules?.label ?? 'Unresolved router';
        if (sites.veto && name === 'canUnload') {
          const message = provider.problem ?? (rules?.restoreContext
            ? 'If canUnload cancels navigation, the router restores the active route context nodes.'
            : 'If canUnload cancels navigation, IRouteContext.node can disagree with the page still on screen.');
          observations.push({
            rule: 'router.cancel-context', ...imperativeSource(member.name),
            state: provider.problem == null ? 'known' : 'unknown',
            value: provider.problem ?? (rules?.restoreContext ? 'restored' : 'not-restored'), message: `${label}: ${message}`,
          });
        }
        // #2605 is about what a subsequent failed navigation restores,
        // not the context.node immediately after a canUnload veto. The
        // policy is shared by every mount under this registration.
        if (sites.veto === 'boolean' && !refusals.has(options)) {
          refusals.add(options);
          const message = provider.problem ?? ('If ' + name + ' refuses navigation and the next request needs a restore, '
            + (rules?.recovery ? 'the restore targets the displayed page.' : 'the restore can retry the refused request instead of the displayed page.')
            + ' Test a route miss after refusal.');
          observations.push({
            rule: 'router.navigation-recovery', ...imperativeSource(member.name),
            state: provider.problem == null ? 'known' : 'unknown',
            value: provider.problem ?? (rules?.recovery ? 'restore-visible' : 'restore-requested'), message: `${label}: ${message}`,
          });
        }
        if (!sites.writes.length || !sites.titleAnnotation) continue;
        const ownerProblem = provider.problem ?? sites.titleType?.reason ?? (
          provider.manifest == null || sites.titleType?.manifest == null
          || canonicalTypeSystemPath(provider.manifest) !== canonicalTypeSystemPath(sites.titleType.manifest)
            ? 'Check whether the RouteNode type and registered router come from the same package.'
            : null);
        for (const write of sites.writes) {
          const problem = ownerProblem ?? (app.preTemplate.framework.profile === 'installed' && rules && provider.manifest
            ? titleDeclarationProblem(types, sites.titleAnnotation, provider.manifest, rules.writableTitle, write)
            : null);
          const message = problem ?? (rules?.writableTitle
            ? 'The TypeScript declaration allows assigning RouteNode.title.'
            : 'TypeScript declares RouteNode.title readonly, even though JavaScript can assign it.');
          observations.push({
            rule: 'router.node-title', ...imperativeSource(write), state: problem == null ? 'known' : 'unknown',
            value: problem ?? (rules?.writableTitle ? 'writable' : 'readonly'), message: `${label}: ${message}`,
          });
        }
      }
    }
  }
  return observations;
}
