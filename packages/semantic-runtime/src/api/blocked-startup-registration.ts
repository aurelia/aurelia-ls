import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { blockedFacadeRegistrationSpread } from '../configuration/aurelia-evaluation-runtime.js';
import { isStaticInvocationOccurrence } from '../evaluation/invocation.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { SemanticDiagnosticTemplateScope } from './contracts.js';

/** A real Aurelia registration spread suspended before the application started.
 * Use this emission's evaluation, never a project-wide search for register(). */
export function blockedStartupRegistration(
  emission: AureliaAppWorldProjectEmission, onlySource?: AddressHandle,
): SemanticDiagnosticTemplateScope['blockedStartup'] {
  const ownership = emission.project.sourceOwnership;
  for (const source of emission.evaluation.sources) {
    if (!source.evaluation || !source.sourceFile) continue;
    if (onlySource != null && onlySource !== source.admission.addressHandle) continue;
    for (const invocation of source.evaluation.invocationEvaluations) {
      if (isStaticInvocationOccurrence(invocation)) continue;
      const spread = blockedFacadeRegistrationSpread(invocation);
      if (!spread || spread.getSourceFile() !== source.sourceFile) continue;
      const owner = ownership.resolveProjectPath(source.admission.path);
      if (owner.kind !== 'resolved') continue;
      return { path: owner.source.workspacePath, start: spread.getStart(source.sourceFile), end: spread.end };
    }
  }
  return undefined;
}
