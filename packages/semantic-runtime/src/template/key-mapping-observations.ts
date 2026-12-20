import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { ListenerBinding } from './runtime-binding.js';
import { hasFrameworkModifierHandlers } from './listener-services.js';
import { listenerModifierTokens } from './runtime-event-modifier.js';
import { resourceLocalRuntimeBindings } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** The key map can justify a modifier candidate, not a particular event dispatch:
 * applications can register a custom IModifiedEventHandlerCreator. */
export function collectKeyMappingObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const world = resource.compilation.compilerWorld;
  const mapping = world.world.runtimeKeyMappingConfiguration;
  const rows: SemanticFrameworkObservation[] = [];
  let stock: boolean | undefined;
  for (const binding of resourceLocalRuntimeBindings(store, resource)) {
    if (!(binding instanceof ListenerBinding) || binding.eventModifier == null
      || (binding.eventName !== 'keydown' && binding.eventName !== 'keyup')) continue;
    const source = authoredSourceAddressForAnchorHandle(store, binding.eventModifierSourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    for (const { name, start, end } of listenerModifierTokens(binding.eventModifier, source.sourceSpan)) {
      const rule = name === 'space' || name === 'tab' ? 'keyboard-space-tab'
        : name === 'z' || name === '90' || name === '122' ? 'keyboard-z' : null;
      if (rule == null) continue;
      stock ??= hasFrameworkModifierHandlers(store.handles, world.container);
      const state = world.frameworkRules?.find(row => row.id === rule)?.state;
      const entry = mapping.keys.find(row => row.modifier === name);
      const known = stock && mapping.keyDomainClosed && mapping.metaDomainClosed
        && !mapping.meta.some(row => row.modifier === name)
        && (entry?.sourceAddressHandle != null || state === 'enabled' || state === 'disabled');
      rows.push({
        rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
        start, end, state: known ? 'known' : 'unknown',
        value: !known ? 'unknown' : entry == null ? 'absent' : 'key:' + entry.runtimeName,
        message: !known ? 'Verify the runtime-html version, key map and registered modifier handlers for “' + name + '”.'
          : entry == null ? 'The keyboard map does not include “' + name + '”.'
            : 'The ' + (entry.sourceAddressHandle == null ? 'default' : 'application') + ' keyboard map sends “'
              + name + '” to ' + (entry.runtimeName === ' ' ? 'a space (U+0020)' : 'key “' + entry.runtimeName + '”') + '.',
      });
    }
  }
  return rows;
}
