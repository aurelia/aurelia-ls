import type { SemanticFrameworkObservation, SemanticFrameworkRule } from '../framework/versions.js';

export type ObservationSite = Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end'>;

/** The caller establishes the authored site. A known rule cannot close
 * an unresolved receiver, provider or effective option at that site. */
export function observeRule(
  site: ObservationSite,
  selected: SemanticFrameworkRule,
  disabled: string,
  enabled: string,
  open?: string,
): SemanticFrameworkObservation {
  const unknown = selected.state === 'unknown' || open != null;
  return {
    ...site, rule: selected.id, state: unknown ? 'unknown' : 'known',
    value: unknown ? 'unknown' : selected.state,
    message: open ?? (selected.state === 'unknown' ? selected.explanation : selected.state === 'enabled' ? enabled : disabled),
  };
}
