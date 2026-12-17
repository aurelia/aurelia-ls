import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { hasStaticModifier, isNestedExecutionBoundary, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import { checkerRawTypeAssignable } from '../type-system/checker-type-assignability.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { registeredRouterManifest, routerProviderProblem } from './imperative.js';
import { forEachGuardResult } from './imperative-guards.js';
import { NavigationImports, type NavigationImport } from './imperative-imports.js';
import { createImperativeOwnerReader, imperativeOwnerClasses, imperativeSource } from './imperative-owners.js';
import { routerInterpretation } from './interpretation.js';
import type { RouterOptionsModel } from './model.js';
import { RouterProductDetails } from './product-details.js';
import { routeRuntimeContextsByComponentDefinition } from './route-topology-index.js';
import { routerViewModelHookKindForName, RouterViewModelHookKind } from './route-view-model-hook.js';

interface HookSites {
  veto: boolean;
  writes: ts.Expression[];
  titleType: NavigationImport | null;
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
  const sites: HookSites = { veto: false, writes: [], titleType: binding?.name === 'RouteNode' ? binding : null };
  if (fn.body == null) return sites;
  if (unload) {
    forEachGuardResult(types, fn.body, result => {
      if (sites.veto) return;
      const returned = types.readProgramTypeAtLocation(result);
      const checker = types.checker;
      sites.veto = returned != null
        && checkerRawTypeAssignable(checker, checker.getFalseType(), checker.getAwaitedType(returned) ?? returned);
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
  store: KernelStore, app: AureliaAppWorldProjectEmission, signal?: AbortSignal,
): readonly SemanticFrameworkObservation[] {
  const contexts = routeRuntimeContextsByComponentDefinition(app.routeContexts, app.routeRuntimeTopology);
  if (!app.routeRuntimeTopology.readRouteContexts().some(row => row.parent != null)) return [];
  const classes = imperativeOwnerClasses(app, undefined, signal);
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
      const sites = hookSites(app.typeSystem.forSourceFile(member.getSourceFile().fileName), imports, name, fn);
      if (!sites.veto && !sites.writes.length) continue;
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
        if (sites.veto) {
          const message = provider.problem ?? (rules?.restoreContext
            ? 'If canUnload cancels navigation, the router restores the active route context nodes.'
            : 'If canUnload cancels navigation, IRouteContext.node can disagree with the page still on screen.');
          observations.push({
            rule: 'router.cancel-context', ...imperativeSource(member.name),
            state: provider.problem == null ? 'known' : 'unknown',
            value: provider.problem ?? (rules?.restoreContext ? 'restored' : 'not-restored'), message: `${label}: ${message}`,
          });
        }
        for (const write of sites.writes) {
          const problem = provider.problem ?? sites.titleType?.reason ?? (
            provider.manifest == null || sites.titleType?.manifest == null
            || canonicalTypeSystemPath(provider.manifest) !== canonicalTypeSystemPath(sites.titleType.manifest)
              ? 'Check whether the RouteNode type and registered router come from the same package.' : null);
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
