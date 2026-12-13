import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { LetBindingInstruction } from './instruction-ir.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Project actual compiler targets, not a second normalization of the attribute text. */
export function collectLetObservations(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const { compilerWorld, compiledTemplate } = resource.compilation;
  const rule = 'let-underscores';
  const selection = compilerWorld.frameworkRules?.find(row => row.id === rule);
  const known = selection != null && selection.state !== 'unknown';
  const observations: SemanticFrameworkObservation[] = [];
  for (const binding of compiledTemplate.instructions) {
    if (!(binding instanceof LetBindingInstruction)) continue;
    const source = authoredSourceAddressForAnchorHandle(store, binding.targetSourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const name = binding.attribute.rawName;
    if (name == null) continue;
    const spelling = !name.includes('_') ? ''
      : selection?.state === 'enabled' ? ' The compiler preserves underscores.'
      : ' The compiler treats underscores as word separators.';
    observations.push({
      rule,
      filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start,
      end: source.sourceSpan.end,
      state: known ? 'known' : 'unknown',
      value: known ? binding.target : 'unknown',
      message: known
        ? `<let ${name}> targets '${binding.target}'.${spelling}`
        : `Cannot verify the target of <let ${name}>. Check the template compiler resolved by the app.`,
    });
  }
  return observations;
}
