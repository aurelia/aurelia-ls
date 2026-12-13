import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { ListenerBinding } from './runtime-binding.js';
import { resourceLocalRuntimeBindings } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** The key map can justify a modifier candidate, not a particular event dispatch:
 * applications can register a custom IModifiedEventHandlerCreator. */
export function collectKeyMappingObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rule = 'keyboard-z';
  const world = resource.compilation.compilerWorld;
  const state = world.frameworkRules?.find(row => row.id === rule)?.state;
  const mapping = world.world.runtimeKeyMappingConfiguration;
  const rows: SemanticFrameworkObservation[] = [];
  for (const binding of resourceLocalRuntimeBindings(store, resource)) {
    if (!(binding instanceof ListenerBinding) || binding.eventModifier == null
      || (binding.eventName !== 'keydown' && binding.eventName !== 'keyup')) continue;
    const tokens = binding.eventModifier.split(/[:+.]/u).filter(token => token === 'z' || token === '90' || token === '122');
    if (tokens.length !== 1) continue;
    const token = tokens[0]!;
    const entry = mapping.keys.find(row => row.modifier === token);
    const source = authoredSourceAddressForAnchorHandle(store, binding.eventModifierSourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const known = mapping.keyDomainClosed && (entry?.sourceAddressHandle != null
      || state === (entry == null ? 'disabled' : 'enabled'));
    rows.push({
      rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end,
      state: known ? 'known' : 'unknown',
      value: !known ? 'unknown' : entry == null ? 'absent' : 'key:' + entry.runtimeName,
      message: !known ? 'Check the runtime-html version and application key map for this keyboard modifier.'
        : entry == null ? 'The default keyboard map does not include “' + token + '”.'
          : 'The ' + (entry.sourceAddressHandle == null ? 'default' : 'application') + ' keyboard map sends “'
            + token + '” to key “' + entry.runtimeName + '”.',
    });
  }
  return rows;
}
