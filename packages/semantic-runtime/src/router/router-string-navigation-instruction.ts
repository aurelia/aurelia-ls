import {
  parseRouteExpression,
  type ParsedRouteExpression,
} from './route-expression-parser.js';

/** #2590 changes two independent operations: where normalization
 * stops at a delimiter and whether stripping runs to a fixed point.
 * Hash mode keeps query-first precedence even on the split profiles. */
export function normalizeBrowserPath(value: string, split: boolean, hash = false): string {
  const query = hash || !split ? value.indexOf('?') : -1;
  const end = query < 0 ? value.search(/[?#]/u) : query;
  const path = end < 0 ? value : value.slice(0, end);
  let length = path.length;
  do {
    if (path.endsWith('/', length)) length--;
    else if (path.endsWith('/index.html', length)) length -= 11;
    else break;
  } while (split);
  return path.slice(0, length) + value.slice(path.length);
}

/** BrowserLocationManager compares URL.pathname, not raw configuration. */
export function deploymentPrefix(path: string, split: boolean): string {
  return normalizeBrowserPath(path, split).replace(/\/$/u, '');
}

/**
 * BrowserLocationManager runs before RouteContext consumes string prefixes.
 * Before #2443 it removed any matching prefix, even the root slash in
 * "/target" and the "/app" in "/apple". Object components and path
 * generators are not location strings and must not pass through here.
 */
export function routerLocationInput(
  value: string, basePath: string, hash: boolean, normalizedPaths: boolean, split: boolean,
): string {
  const base = deploymentPrefix(basePath, split) || '/';
  const absolute = value.startsWith('/');
  if (value.startsWith(base) && (!normalizedPaths || base === '/' || value.length === base.length
    || /[/?#]/u.test(value[base.length]!))) {
    value = value.slice(base.length);
  }
  if (hash && value.startsWith('#')) value = value.slice(1);
  const text = normalizeBrowserPath(value, split, hash);
  return normalizedPaths && absolute && !text.startsWith('/') ? '/' + text : text;
}

/** Prefix family handled by RouteContext.createViewportInstructions before RouteExpression parsing. */
export enum RouterStringNavigationInstructionPrefixKind {
  /** No context-relative prefix; the string can be parsed as-is. */
  None = 'none',
  /** Leading `/` selects the root route context before parsing the remaining string. */
  Root = 'root',
  /** Leading `./` selects the current route context before parsing the remaining string. */
  Current = 'current',
  /** Leading `../` segments climb parent route contexts before parsing the remaining string. */
  Parent = 'parent',
}

/** Context-free prefix read for a router string navigation instruction. */
export interface RouterStringNavigationInstructionPrefix {
  readonly rawValue: string;
  readonly prefixKind: RouterStringNavigationInstructionPrefixKind;
  readonly routeExpressionInput: string;
  readonly parentContextTraversalCount: number;
}

/** Context-free parse of a router string navigation instruction after RouteContext prefix handling. */
export interface ParsedRouterStringNavigationInstruction extends RouterStringNavigationInstructionPrefix {
  readonly routeExpression: ParsedRouteExpression;
}

/** Read the context-relative prefix exactly once, leaving context availability to the caller. */
export function normalizeRouterStringNavigationInstructionPrefix(
  value: string,
): RouterStringNavigationInstructionPrefix {
  if (value.startsWith('/')) {
    return {
      rawValue: value,
      prefixKind: RouterStringNavigationInstructionPrefixKind.Root,
      routeExpressionInput: value.slice(1),
      parentContextTraversalCount: 0,
    };
  }
  if (value.startsWith('../')) {
    let parentContextTraversalCount = 0;
    let routeExpressionInput = value;
    while (routeExpressionInput.startsWith('../')) {
      parentContextTraversalCount += 1;
      routeExpressionInput = routeExpressionInput.slice(3);
    }
    return {
      rawValue: value,
      prefixKind: RouterStringNavigationInstructionPrefixKind.Parent,
      routeExpressionInput,
      parentContextTraversalCount,
    };
  }
  if (value.startsWith('./')) {
    return {
      rawValue: value,
      prefixKind: RouterStringNavigationInstructionPrefixKind.Current,
      routeExpressionInput: value.slice(2),
      parentContextTraversalCount: 0,
    };
  }
  return {
    rawValue: value,
    prefixKind: RouterStringNavigationInstructionPrefixKind.None,
    routeExpressionInput: value,
    parentContextTraversalCount: 0,
  };
}

/** Parse a router string navigation instruction in a context-independent source validation lane. */
export function parseRouterStringNavigationInstruction(
  value: string,
): ParsedRouterStringNavigationInstruction {
  const prefix = normalizeRouterStringNavigationInstructionPrefix(value);
  return {
    ...prefix,
    routeExpression: parseRouteExpression(prefix.routeExpressionInput),
  };
}
