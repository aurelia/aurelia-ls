import type { Container } from '../di/container.js';
import { ContainerLookupKey, ContainerLookupKeyKind } from '../di/container-key.js';
import { ContainerResolverSlot } from '../di/container-slot.js';
import { FrameworkIntrinsicDiKey, frameworkIntrinsicDiKeyLocal } from '../di/framework-intrinsic-di-key.js';
import { Resolver } from '../di/resolver.js';
import type { KernelHandleFactory } from '../kernel/handles.js';

function key(handles: KernelHandleFactory, name: FrameworkIntrinsicDiKey): ContainerLookupKey {
  return new ContainerLookupKey(
    handles.identity(frameworkIntrinsicDiKeyLocal(name)), ContainerLookupKeyKind.Interface, name,
  );
}

/** These three default interfaces self-register on demand. A visible registration can replace that path. */
export function hasListenerOverride(
  handles: KernelHandleFactory,
  container: Container,
  name: FrameworkIntrinsicDiKey.IKeyMapping | FrameworkIntrinsicDiKey.IBindingCommandResolver | FrameworkIntrinsicDiKey.IAttributeParser,
): boolean {
  return container.has(key(handles, name), true);
}

/** The stock IEventModifier resolves all creators in the nearest owning container.
 * An arbitrary replacement can reinterpret even a familiar modifier spelling. */
export function hasFrameworkModifierHandlers(handles: KernelHandleFactory, container: Container): boolean {
  for (const name of [FrameworkIntrinsicDiKey.IEventModifier, FrameworkIntrinsicDiKey.IModifiedEventHandlerCreator]) {
    const slots = container.getAll(key(handles, name)).flatMap(lookup => lookup.resolverSlots);
    if (!slots.length || slots.some(slot => !(slot instanceof ContainerResolverSlot)
      || !(slot.resolver instanceof Resolver) || slot.resolver._state?.frameworkKind == null)) return false;
  }
  return true;
}
