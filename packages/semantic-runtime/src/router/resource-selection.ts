import { HtmlNamespaceKind, type HtmlElement } from '../template/html-ir.js';
import { runtimeNodeName } from '../template/runtime-dom-name.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { RouterHrefCustomAttributeResource, RouterLoadCustomAttributeResource } from '../resources/built-in-resources.js';
import { readBuiltInVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import type { TemplateVisibleResourceReference } from '../template/compiler-world-reference.js';
import { HydrateElementInstruction, type HydrateAttributeInstruction, type TemplateInstruction } from '../template/instruction-ir.js';

export const enum RouterResourceInstructionKind {
  Load = 'load',
  Href = 'href',
}

/** HrefCustomAttribute enables interception only on HTML A. The
 * browser distinguishes SVG a from HTML A even for identical markup. */
export function hrefHostKind(host: Pick<HtmlElement, 'tagName' | 'namespace'>): 'anchor' | 'native-href' | 'document-href' {
  const name = runtimeNodeName(host.tagName, host.namespace);
  if (name === 'A' && host.namespace === HtmlNamespaceKind.Html) return 'anchor';
  return name === 'AREA' || name === 'a' || name.includes('-') ? 'native-href' : 'document-href';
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

/** LoadCustomAttribute writes to CustomElement.for(host).viewModel when
 * present. Hydration order and the tag spelling (even 'a') don't decide
 * that branch. Join on the compiler node in this template only. */
export function createLoadReceiverReader(instructions: readonly TemplateInstruction[]) {
  let hosts: Map<ProductHandle, HydrateElementInstruction[]> | undefined;
  return (attribute: HydrateAttributeInstruction, kind: RouterResourceInstructionKind | null): readonly HydrateElementInstruction[] => {
    const node = attribute.node.productHandle;
    if (kind !== RouterResourceInstructionKind.Load || node == null) return [];
    if (!hosts) {
      hosts = new Map();
      for (const host of instructions) {
        if (!(host instanceof HydrateElementInstruction) || host.node.productHandle == null) continue;
        const group = hosts.get(host.node.productHandle);
        if (group) group.push(host);
        else hosts.set(host.node.productHandle, [host]);
      }
    }
    return hosts.get(node) ?? [];
  };
}

export const loadReceiverUncertainty =
  'Router load writes to a custom element view model. Check how it exposes the URL on the anchor.';
