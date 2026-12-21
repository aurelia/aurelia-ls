import type { CheckerTypeShape } from '../type-system/type-shape.js';
import {
  frameworkDeclarationSourceSpec,
  typeOrHeritageMatchesFrameworkDeclarationSource,
} from '../type-system/framework-declaration-source.js';

export const enum RouterViewModelHookKind {
  Configuration = 'configuration',
  Lifecycle = 'lifecycle',
}

const ROUTE_VIEW_MODEL_DECLARATIONS = frameworkDeclarationSourceSpec(
  new Set(['IRouteViewModel']),
  ['@aurelia/router'],
  ['/aurelia/packages/router/'],
);

const NO_SOURCE_PATH_ALIASES = new Map<string, string>();

/** Names that ComponentAgent tests on the instance with the in operator. */
export const routerLifecycleHooks = ['canLoad', 'loading', 'loaded', 'canUnload', 'unloading'] as const;
export type RouterLifecycleHook = typeof routerLifecycleHooks[number];

/** Classify the hooks Aurelia discovers directly on a routed component instance. */
export function routerViewModelHookKindForName(
  name: string,
): RouterViewModelHookKind | null {
  if (name === 'getRouteConfig') return RouterViewModelHookKind.Configuration;
  return routerLifecycleHooks.some(hook => hook === name) ? RouterViewModelHookKind.Lifecycle : null;
}

/** Whether the checker owner explicitly declares IRouteViewModel, directly or through heritage. */
export function checkerTypeDeclaresRouteViewModel(
  typeShape: CheckerTypeShape | null,
): boolean {
  const carrier = typeShape?.carrier;
  return carrier != null && typeOrHeritageMatchesFrameworkDeclarationSource(
    carrier.type,
    carrier.checker,
    NO_SOURCE_PATH_ALIASES,
    ROUTE_VIEW_MODEL_DECLARATIONS,
  );
}
