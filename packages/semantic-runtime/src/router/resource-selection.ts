import type { ProductDetailReadView } from '../kernel/product-details.js';
import { RouterHrefCustomAttributeResource, RouterLoadCustomAttributeResource } from '../resources/built-in-resources.js';
import { readBuiltInVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import type { TemplateVisibleResourceReference } from '../template/compiler-world-reference.js';

export const enum RouterResourceInstructionKind {
  Load = 'load',
  Href = 'href',
}

/** The compiler's winning resource, not the spelling or the name of its class. */
export function selectedRouterAttribute(
  store: ProductDetailReadView,
  resource: TemplateVisibleResourceReference | null,
): RouterResourceInstructionKind | null {
  const selected = readBuiltInVisibleTemplateResource(store, resource);
  return selected instanceof RouterLoadCustomAttributeResource
    ? RouterResourceInstructionKind.Load
    : selected instanceof RouterHrefCustomAttributeResource ? RouterResourceInstructionKind.Href : null;
}
