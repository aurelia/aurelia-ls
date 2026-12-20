import type { IdentityHandle } from '../kernel/handles.js';
import { routerInterpretation } from './interpretation.js';
import {
  RouteableComponentKind,
  type EndpointModel,
  type ParameterModel,
  type RouteConfigContextModel,
  type RouteConfigModel,
} from './model.js';
import type { RouteConfigContextMaterializationProjectResult } from './route-context-materialization.js';
import type { RouteRecognizerMaterializationProjectResult } from './route-recognizer-materialization.js';

export function isLazyRoute(route: RouteConfigModel): boolean {
  return route.component?.componentKind === RouteableComponentKind.Factory
    || route.component?.componentKind === RouteableComponentKind.Promise;
}

/** A parent's explicit id survives discovery. A path-derived id does
 * not exclude a second id supplied by a lazy component (#2556). */
export function unresolvedRouteId(route: RouteConfigModel): boolean {
  return route.idOrigin !== 'mount-id' && isLazyRoute(route);
}

/** For one local spelling, explicit identities outrank derived ones only on split schemes. */
export function selectLocalRouteId(matches: readonly RouteConfigModel[], split: boolean): RouteConfigModel | null {
  const written = split ? matches.filter(child => child.idOrigin === 'component-id' || child.idOrigin === 'mount-id') : [];
  const candidates = written.length === 0 ? matches : written;
  return split && candidates.length > 1 ? null : candidates[0] ?? null;
}

export const enum EagerRouteComponentKind {
  String = 'string',
  RouteConfig = 'route-config',
  RouteableComponent = 'routeable-component',
}

export type EagerRouteComponent =
  | {
      readonly kind: EagerRouteComponentKind.String;
      readonly value: string;
      readonly localName: string;
    }
  | {
      readonly kind: EagerRouteComponentKind.RouteConfig;
      readonly routeConfigIdentityHandle: IdentityHandle;
      readonly localName: string | null;
    }
  | {
      readonly kind: EagerRouteComponentKind.RouteableComponent;
      readonly resolvedIdentityHandle: IdentityHandle | null;
      readonly localName: string | null;
    };

export type EagerRouteParameterValue =
  | {
      readonly kind: 'closed';
      readonly value: string | null;
      /** A sample for shape recognition only; never use as a migration value. */
      readonly placeholder?: true;
    }
  | {
      readonly kind: 'open';
      readonly reason: string;
    };

export interface EagerRouteParameters {
  readonly values: ReadonlyMap<string, EagerRouteParameterValue>;
  readonly mayHaveUnknownProperties: boolean;
}

export interface EagerPathGenerationInstruction {
  readonly component: EagerRouteComponent;
  readonly params: EagerRouteParameters;
  readonly viewport: string | null;
  readonly children: readonly EagerPathGenerationInstruction[];
}

export interface EagerPathEndpointCandidate {
  readonly path: string;
  readonly endpoint: EndpointModel;
}

export type EagerPathEndpointSelection =
  | {
      readonly kind: 'selected';
      readonly component: string | null;
      readonly routeConfig: RouteConfigModel;
      readonly candidates: readonly EagerPathEndpointCandidate[];
      readonly errors: readonly string[];
      readonly throwOnFailure: boolean;
    }
  | Extract<EagerPathGenerationResult, { readonly kind: 'not-eager' | 'open' | 'failed' }>;

export type EagerPathGenerationResult =
  | {
      readonly kind: 'generated';
      readonly path: string;
      readonly query: ReadonlyMap<string, string>;
      readonly consumed: ReadonlyMap<string, string>;
      readonly endpoint: EndpointModel;
      readonly routeConfig: RouteConfigModel;
    }
  | {
      readonly kind: 'not-eager';
      readonly component: string | null;
    }
  | {
      readonly kind: 'open';
      readonly component: string | null;
      readonly reason: string;
      readonly decodingFailed?: true;
    }
  | {
      readonly kind: 'failed';
      readonly component: string | null;
      readonly routeConfig: RouteConfigModel | null;
      readonly path: string | null;
      readonly errors: readonly string[];
    };

interface EagerRouteCandidate {
  readonly routeConfig: RouteConfigModel | null;
  readonly paths: readonly string[];
  readonly throwOnFailure: boolean;
}

/** Framework-shaped endpoint lookup for RouteConfigContext._generateViewportInstruction. */
export class RouteEagerPathGenerationIndex {
  private readonly routeConfigsByIdentity: ReadonlyMap<IdentityHandle, RouteConfigModel>;
  private readonly endpointsByRecognizerAndPath: ReadonlyMap<string, EndpointModel>;
  private readonly routeContexts: RouteConfigContextMaterializationProjectResult;

  constructor(
    routeContexts: RouteConfigContextMaterializationProjectResult,
    routeRecognizer: RouteRecognizerMaterializationProjectResult,
  ) {
    this.routeContexts = routeContexts;
    this.routeConfigsByIdentity = new Map(
      routeContexts.readRouteConfigs().map((routeConfig) => [routeConfig.identityHandle, routeConfig] as const),
    );
    this.endpointsByRecognizerAndPath = new Map(
      routeRecognizer.readEndpoints().flatMap((endpoint) => {
        const recognizerIdentity = endpoint.recognizer.identityHandle;
        return recognizerIdentity == null
          ? []
          : [[endpointKey(recognizerIdentity, endpoint.path), endpoint] as const];
      }),
    );
  }

  generate(
    routeConfigContext: RouteConfigContextModel,
    instruction: EagerPathGenerationInstruction,
    parentRoutePath: string | null = null,
    split = this.splitPathAndIdentity(routeConfigContext),
  ): EagerPathGenerationResult {
    const selection = this.selectEndpointCandidates(routeConfigContext, instruction.component, parentRoutePath);
    if (selection.kind !== 'selected') {
      return selection;
    }
    const errors = [...selection.errors];
    let result: PathGenerationCandidateResult | null = null;
    let initialScore = 0;
    for (const candidate of selection.candidates) {
      const generated = this.generateForEndpoint(
        candidate,
        instruction.params,
        errors,
        split,
      );
      if (generated.kind === 'open') {
        return {
          kind: 'open',
          component: componentLabel(instruction.component),
          reason: generated.reason,
        };
      }
      if (generated.kind === 'failed') {
        continue;
      }
      // RC.2 compares subsequent aliases to the first successful score, not a running maximum.
      if (result == null) {
        result = generated;
        initialScore = generated.consumed.size;
      } else if (generated.consumed.size > initialScore) {
        result = generated;
        if (split) initialScore = generated.consumed.size;
      }
    }

    if (result == null) {
      return selection.throwOnFailure
        ? {
            kind: 'failed',
            component: selection.component,
            routeConfig: selection.routeConfig,
            path: firstPath(selection.routeConfig.paths),
            errors,
          }
        : {
            kind: 'not-eager',
            component: selection.component,
          };
    }

    // RecognizedRoute decodes what it receives. Before #2592 it got
    // raw structured values, not the separately encoded URL segment.
    // Keep generation text unchanged and share the decoded values across
    // recognition and comparison. Never feed an invalid escape to a later
    // materializer as if an activation were proved.
    const consumed = new Map(result.consumed);
    if (!split) {
      for (const [name, raw] of consumed) {
        if (!raw.includes('%')) continue;
        try { consumed.set(name, decodeURIComponent(raw)); }
        catch (error) {
          if (!(error instanceof URIError)) throw error;
          return { kind: 'open', component: selection.component, decodingFailed: true,
            reason: `URIError decoding structured parameter “${name}” before navigation.` };
        }
      }
    }
    return {
      kind: 'generated',
      path: result.path,
      query: result.query,
      consumed,
      endpoint: result.endpoint,
      routeConfig: selection.routeConfig,
    };
  }

  selectEndpointCandidates(
    routeConfigContext: RouteConfigContextModel,
    component: EagerRouteComponent,
    parentRoutePath: string | null = null,
  ): EagerPathEndpointSelection {
    const componentName = componentLabel(component);
    if (component.kind === EagerRouteComponentKind.String && this.childRouteConfigs(routeConfigContext).some(unresolvedRouteId)) {
      return { kind: 'open', component: componentName, reason: 'A lazy component could change the matching route ids.' };
    }
    const candidate = this.candidateFor(routeConfigContext, component);
    if (candidate == null) {
      return { kind: 'not-eager', component: componentName };
    }
    if (candidate.routeConfig == null) {
      return {
        kind: 'failed',
        component: componentName,
        routeConfig: null,
        path: firstPath(candidate.paths),
        errors: [],
      };
    }

    const normalizedParentPath = normalizeParentRoutePath(
      routeConfigContext,
      this.routeConfigsByIdentity,
      this.routeContexts.usesEagerLoading(routeConfigContext),
      parentRoutePath,
    );
    if (normalizedParentPath.kind === 'open') {
      return {
        kind: 'open',
        component: componentName,
        reason: normalizedParentPath.reason,
      };
    }

    const candidates: EagerPathEndpointCandidate[] = [];
    const errors: string[] = [];
    const recognizerIdentity = routeConfigContext.recognizer.identityHandle;
    if (recognizerIdentity == null) {
      return {
        kind: 'open',
        component: componentName,
        reason: `RouteConfigContext '${routeConfigContext.identityHandle}' does not expose a materialized RouteRecognizer identity.`,
      };
    }
    for (const path of candidate.paths) {
      const endpointPath = (normalizedParentPath.value?.length ?? 0) > 0
        ? `${normalizedParentPath.value}/${path}`
        : path;
      const endpoint = this.endpointsByRecognizerAndPath.get(endpointKey(recognizerIdentity, endpointPath)) ?? null;
      if (endpoint == null) {
        errors.push(`No endpoint found for the path: '${path}'.`);
      } else {
        candidates.push({ path, endpoint });
      }
    }
    return {
      kind: 'selected',
      component: componentName,
      routeConfig: candidate.routeConfig,
      candidates,
      errors,
      throwOnFailure: candidate.throwOnFailure,
    };
  }

  private candidateFor(
    routeConfigContext: RouteConfigContextModel,
    component: EagerRouteComponent,
  ): EagerRouteCandidate | null {
    switch (component.kind) {
      case EagerRouteComponentKind.RouteConfig: {
        const routeConfig = this.routeConfigsByIdentity.get(component.routeConfigIdentityHandle) ?? null;
        return routeConfig == null
          ? null
          : {
              routeConfig,
              paths: routeConfig.paths,
              throwOnFailure: true,
            };
      }
      case EagerRouteComponentKind.String: {
        const matches = this.childRouteConfigs(routeConfigContext).filter(child => child.id === component.value);
        const split = this.splitPathAndIdentity(routeConfigContext);
        const routeConfig = selectLocalRouteId(matches, split);
        return routeConfig == null
          ? null
          : {
              routeConfig,
              paths: routeConfig.paths,
              throwOnFailure: false,
            };
      }
      case EagerRouteComponentKind.RouteableComponent: {
        const routeConfig = this.childRouteConfigs(routeConfigContext).find((child) =>
          child.component?.resolvedIdentityHandle != null
          && child.component.resolvedIdentityHandle === component.resolvedIdentityHandle
        ) ?? null;
        return routeConfig == null
          ? {
              routeConfig: null,
              paths: [],
              throwOnFailure: true,
            }
          : {
              routeConfig,
              paths: routeConfig.paths,
              throwOnFailure: true,
            };
      }
    }
  }

  private splitPathAndIdentity(context: RouteConfigContextModel): boolean {
    const options = this.routeContexts.routerOptions.readRouterOptionsForReference(context.options);
    return routerInterpretation(options?.activeProfile)?.splitPathAndIdentity === true;
  }

  private childRouteConfigs(
    routeConfigContext: RouteConfigContextModel,
  ): readonly RouteConfigModel[] {
    return routeConfigContext.childRoutes.flatMap((reference) => {
      const identityHandle = reference.identityHandle;
      const routeConfig = identityHandle == null
        ? null
        : this.routeConfigsByIdentity.get(identityHandle) ?? null;
      return routeConfig == null ? [] : [routeConfig];
    });
  }

  private generateForEndpoint(
    candidate: EagerPathEndpointCandidate,
    params: EagerRouteParameters,
    errors: string[],
    split: boolean,
  ): PathGenerationCandidateResult {
    const { endpoint, path } = candidate;
    let generatedPath = candidate.path;
    const consumed = new Map<string, string>();
    for (const parameter of endpoint.parameters) {
      const parameterValue = params.values.get(parameter.name) ?? null;
      if (parameterValue?.kind === 'open') {
        return {
          kind: 'open',
          reason: `Route parameter '${parameter.name}' is not statically closed. ${parameterValue.reason}`,
        };
      }
      const value = parameterValue?.value ?? null;
      if (value == null || String(value).length === 0) {
        if (!parameter.isOptional) {
          if (params.mayHaveUnknownProperties) {
            return {
              kind: 'open',
              reason: `Required route parameter '${parameter.name}' is absent from known params but params may have unknown properties.`,
            };
          }
          errors.push(`No value for the required parameter '${parameter.name}' is provided for the path: '${path}'.`);
          return { kind: 'failed' };
        }
        generatedPath = replaceParameter(generatedPath, parameter, '', split);
        continue;
      }
      if (!satisfiesPattern(parameter, value)) {
        errors.push(`The value '${value}' for the parameter '${parameter.name}' does not satisfy the pattern '${parameter.pattern}'.`);
        return { kind: 'failed' };
      }
      consumed.set(parameter.name, value);
      generatedPath = replaceParameter(generatedPath, parameter, encodeURIComponent(value), split);
    }
    if (params.mayHaveUnknownProperties) {
      return {
        kind: 'open',
        reason: `Route params for path '${path}' may contain unknown query parameters.`,
      };
    }
    for (const [key, value] of params.values) {
      if (!consumed.has(key) && value.kind === 'open') {
        return {
          kind: 'open',
          reason: `Route query parameter '${key}' is not statically closed. ${value.reason}`,
        };
      }
    }

    return {
      kind: 'generated',
      endpoint,
      path: generatedPath.replace(/\/\//g, '/'),
      consumed,
      query: queryParams(params, consumed),
    };
  }
}

type PathGenerationCandidateResult =
  | {
      readonly kind: 'generated';
      readonly path: string;
      readonly endpoint: EndpointModel;
      readonly consumed: ReadonlyMap<string, string>;
      readonly query: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: 'open';
      readonly reason: string;
    }
  | {
      readonly kind: 'failed';
    };

function normalizeParentRoutePath(
  routeConfigContext: RouteConfigContextModel,
  routeConfigsByIdentity: ReadonlyMap<IdentityHandle, RouteConfigModel>,
  useEagerLoading: boolean,
  parentRoutePath: string | null,
): { readonly kind: 'closed'; readonly value: string | null } | { readonly kind: 'open'; readonly reason: string } {
  if (!useEagerLoading) {
    return { kind: 'closed', value: null };
  }
  if (parentRoutePath != null) {
    return { kind: 'closed', value: parentRoutePath };
  }
  if (routeConfigContext.parent == null) {
    return { kind: 'closed', value: '' };
  }
  const routeConfigIdentity = routeConfigContext.config.identityHandle;
  const routeConfig = routeConfigIdentity == null
    ? null
    : routeConfigsByIdentity.get(routeConfigIdentity) ?? null;
  if (routeConfig == null) {
    return {
      kind: 'open',
      reason: `RouteConfigContext '${routeConfigContext.identityHandle}' references an unmaterialized RouteConfig.`,
    };
  }
  return { kind: 'closed', value: routeConfig.paths.find((path) => path.length > 0) ?? null };
}

function endpointKey(recognizerIdentity: IdentityHandle, path: string): string {
  return `${recognizerIdentity}\0${path}`;
}

function componentLabel(component: EagerRouteComponent): string | null {
  switch (component.kind) {
    case EagerRouteComponentKind.String:
      return component.value;
    case EagerRouteComponentKind.RouteConfig:
    case EagerRouteComponentKind.RouteableComponent:
      return component.localName;
  }
}

function firstPath(paths: readonly string[]): string | null {
  return paths[0] ?? null;
}

function replaceParameter(
  path: string,
  parameter: ParameterModel,
  value: string,
  split: boolean,
): string {
  if (split) {
    // #2595: replace complete parameter segments, not the first matching
    // substring in literal text. A constraint belongs to that segment.
    const name = (parameter.isStar ? '*' : ':') + parameter.name;
    return path.split('/').map(segment => segment === name || !parameter.isStar
      && (segment === name + '?' || segment.startsWith(name + '{{')) ? value : segment).join('/');
  }
  const pattern = parameter.isStar
    ? `*${parameter.name}`
    : parameter.isOptional
      ? `:${parameter.name}?`
      : `:${parameter.name}`;
  return path.replace(pattern, value);
}

function satisfiesPattern(
  parameter: ParameterModel,
  value: string,
): boolean {
  return parameter.pattern == null || new RegExp(parameter.pattern).test(value);
}

function queryParams(
  params: EagerRouteParameters,
  consumed: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const query = new Map<string, string>();
  for (const [key, value] of params.values) {
    if (consumed.has(key) || value.kind !== 'closed' || value.value == null) {
      continue;
    }
    query.set(key, value.value);
  }
  return query;
}
