import type { KernelStore } from '../kernel/store.js';
import { uncertainLetMessage, type UncertainLetTarget } from '../template/let-target-authority.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import {
  SemanticRuntimeAnswerCoverage, SemanticTemplateRenameUnavailableReason,
  type SemanticRuntimeSourceCursorInput, type SemanticTemplateBindingUncertainty,
} from './contracts.js';
import { uncertainLetAtCursor } from './let-authority.js';
import { uncertainListenerAtCursor, type PossibleListenerRead } from './listener-authority.js';

/** Match the compiler fact once. Navigation can retain an independently
 * proven owner elsewhere; a rename needs every participating occurrence. */
export function bindingUncertainty(cause: PossibleListenerRead | UncertainLetTarget) {
  const listener = 'attribute' in cause;
  const editBlocker: SemanticTemplateBindingUncertainty = listener
    ? 'listener-target-unverified' : 'let-target-unverified';
  return {
    editBlocker,
    reason: SemanticTemplateRenameUnavailableReason.UnresolvedCandidates,
    coverage: SemanticRuntimeAnswerCoverage.Open,
    summary: listener
      ? 'Cannot verify whether “' + cause.attribute + '” binds “' + cause.name
        + '”. Check the loaded template compiler, dev and build entries, and registered commands before renaming.'
      : uncertainLetMessage(cause),
  } as const;
}

/** The exact spelling and authored range are known. A declaration to
 * navigate to, occurrences to report or a replacement are not. */
export function uncertainBindingAtCursor(
  store: KernelStore, resources: readonly TemplateResourceRuntimeAnalysisEmission[], cursor: SemanticRuntimeSourceCursorInput,
) {
  const listener = uncertainListenerAtCursor(store, resources, cursor);
  if (listener) return { ...bindingUncertainty(listener), name: listener.name, source: listener.source };
  for (const resource of resources) {
    const local = uncertainLetAtCursor(store, resource, cursor);
    if (local) return { ...bindingUncertainty(local.target), name: local.name, source: local.source };
  }
  return null;
}
