import type ts from 'typescript';
import type { AddressHandle } from '../kernel/handles.js';
import type {
  AttributePatternObservation,
  ResourceAliasObservation,
  ResourceTargetObservation,
} from './resource-observation-primitives.js';
import type { AttributePatternDefinition } from './attribute-pattern-definition.js';
import type { BindingBehaviorDefinition } from './binding-behavior-definition.js';
import type { BindingCommandDefinition } from './binding-command-definition.js';
import type { CustomAttributeDefinition } from './custom-attribute-definition.js';
import type { CustomElementDefinition } from './custom-element-definition.js';
import { NamedResourceDefinitionContributionKind, ResourceDefinitionKind } from './resource-kind.js';
import type { ValueConverterDefinition } from './value-converter-definition.js';

export class CustomElementDefinitionHeader {
  get type(): ResourceDefinitionKind.CustomElement { return ResourceDefinitionKind.CustomElement; }

  constructor(
    /** Runtime target that will act as the custom element view model type. */
    readonly target: ResourceTargetObservation | null,
    /** Static custom element name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same custom element definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public custom element name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class CustomAttributeDefinitionHeader {
  get type(): ResourceDefinitionKind.CustomAttribute { return ResourceDefinitionKind.CustomAttribute; }

  constructor(
    /** Runtime target that will act as the custom attribute view model type. */
    readonly target: ResourceTargetObservation | null,
    /** Static custom attribute name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same custom attribute definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public custom attribute name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class TemplateControllerDefinitionHeader {
  get type(): ResourceDefinitionKind.TemplateController { return ResourceDefinitionKind.TemplateController; }

  constructor(
    /** Runtime target that will act as the template controller view model type. */
    readonly target: ResourceTargetObservation | null,
    /** Static template controller attribute name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same template controller definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public template controller name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class ValueConverterDefinitionHeader {
  get type(): ResourceDefinitionKind.ValueConverter { return ResourceDefinitionKind.ValueConverter; }

  constructor(
    /** Runtime target that will act as the value converter implementation type. */
    readonly target: ResourceTargetObservation | null,
    /** Static value converter name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same value converter definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public value converter name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class BindingBehaviorDefinitionHeader {
  get type(): ResourceDefinitionKind.BindingBehavior { return ResourceDefinitionKind.BindingBehavior; }

  constructor(
    /** Runtime target that will act as the binding behavior implementation type. */
    readonly target: ResourceTargetObservation | null,
    /** Static binding behavior name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same binding behavior definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public binding behavior name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class BindingCommandDefinitionHeader {
  get type(): ResourceDefinitionKind.BindingCommand { return ResourceDefinitionKind.BindingCommand; }

  constructor(
    /** Runtime target that will act as the binding command implementation type. */
    readonly target: ResourceTargetObservation | null,
    /** Static binding command name when recognition closed over one. */
    readonly name: string | null,
    /** Static aliases that name the same binding command definition. */
    readonly aliases: readonly ResourceAliasObservation[] = [],
    /** Exact authored token for the public binding command name, when one exists. */
    readonly nameSourceNode: ts.Node | null = null,
  ) {}
}

export class AttributePatternDefinitionHeader {
  get type(): ResourceDefinitionKind.AttributePattern { return ResourceDefinitionKind.AttributePattern; }

  constructor(
    /** Runtime target that supplies the attribute pattern behavior. */
    readonly target: ResourceTargetObservation | null,
    /** Static parser pattern definitions recognized for this target. */
    readonly patterns: readonly AttributePatternObservation[] = [],
  ) {}
}

export type NamedResourceDefinitionHeader =
  | CustomElementDefinitionHeader
  | CustomAttributeDefinitionHeader
  | TemplateControllerDefinitionHeader
  | ValueConverterDefinitionHeader
  | BindingBehaviorDefinitionHeader
  | BindingCommandDefinitionHeader;

export type ResourceDefinitionHeader =
  | NamedResourceDefinitionHeader
  | AttributePatternDefinitionHeader;

export type FullResourceDefinition =
  | CustomElementDefinition
  | CustomAttributeDefinition
  | ValueConverterDefinition
  | BindingBehaviorDefinition
  | BindingCommandDefinition
  | AttributePatternDefinition;

export type TemplateCompilableResourceDefinition =
  | CustomElementDefinition
  | CustomAttributeDefinition;

/** ModuleLoader reads resource metadata before the container's static $au fallback. */
export function hasModuleResourceMetadata(definition: FullResourceDefinition): boolean {
  if (definition.type === ResourceDefinitionKind.AttributePattern) return false;
  const kind = definition.contributions[0]?.contributionKind;
  return kind === NamedResourceDefinitionContributionKind.Annotation
    || kind === NamedResourceDefinitionContributionKind.DefinitionObject
    || kind === NamedResourceDefinitionContributionKind.Convention;
}

/** Exact authored public-name token for a named resource definition, without declaration fallback. */
export function resourceDefinitionNameSourceAddressHandle(
  definition: FullResourceDefinition,
): AddressHandle | null {
  return 'nameSourceAddressHandle' in definition ? definition.nameSourceAddressHandle : null;
}

/**
 * Best navigation/identity witness for a resource's primary runtime name.
 *
 * Named definitions prefer their exact name token, then target token, then broad definition carrier. Syntax resources
 * without a public-name field preserve their historical broad definition-source fallback.
 */
export function resourceDefinitionNameNavigationAddressHandle(
  definition: FullResourceDefinition,
): AddressHandle | null {
  return 'nameSourceAddressHandle' in definition
    ? definition.nameSourceAddressHandle
      ?? definition.target.addressHandle
      ?? definition.sourceAddressHandle
    : definition.sourceAddressHandle;
}

export function taxonomyResourceKindForDefinition(
  definition: FullResourceDefinition,
): ResourceDefinitionKind {
  return definition.type === ResourceDefinitionKind.CustomAttribute && definition.isTemplateController
    ? ResourceDefinitionKind.TemplateController
    : definition.type;
}
