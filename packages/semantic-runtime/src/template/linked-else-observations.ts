import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { HydrateTemplateControllerInstruction } from './instruction-ir.js';
import { RuntimeControllerIssueKind } from './runtime-controller-issue.js';
import { resourceLocalTemplateInstructions } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';
import {
  BuiltInTemplateControllerName,
  frameworkTemplateControllerSemanticsForController,
  frameworkTemplateControllerSemanticsForInstruction,
} from './template-controller-semantics.js';

const descriptions = {
  terminal: 'This else ends the chain. An inner if does not accept a later sibling else.',
  linked: 'The compiler links this else to the same-element if. Another sibling else can continue the chain.',
  continuation: 'This else follows a linked branch and runs when the preceding conditions are false.',
  orphan: 'This else has no preceding conditional controller to attach to (AUR0810). Check the order of the branches.',
  'missing-sibling': 'This else has no previous controller. If reached, linking throws a TypeError before the runtime can report AUR0810.',
  unknown: 'Cannot verify this else. Check the selected template compiler, runtime-html and controller ownership.',
};

/** Project actual Else.link failures and scope links; an attribute named "else" is not sufficient. */
export function collectLinkedElseObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rule = 'linked-else';
  const selection = resource.compilation.compilerWorld.frameworkRules?.find(row => row.id === rule);
  const { runtimeRendering, scopes } = resource.runtimeAnalysis;
  const branches = resourceLocalTemplateInstructions(resource).filter(
    (instruction): instruction is HydrateTemplateControllerInstruction =>
      instruction instanceof HydrateTemplateControllerInstruction
      && frameworkTemplateControllerSemanticsForInstruction(store, instruction)?.controllerName === BuiltInTemplateControllerName.Else,
  );
  if (branches.length === 0) return [];
  const orphans = new Set(runtimeRendering.controllerIssues.filter(issue =>
    issue.issueKind === RuntimeControllerIssueKind.ElseWithoutIf).map(issue => issue.controllerProductHandle));
  const links = new Map(scopes.templateControllerLinks.map(link => [link.sourceController.productHandle, link]));
  const observations: SemanticFrameworkObservation[] = [];
  for (const branch of branches) {
    const source = authoredSourceAddressForAnchorHandle(store, branch.sourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const controllers = runtimeRendering.readControllersForInstruction(branch.productHandle);
    const outcomes = new Set(controllers.map((controller): keyof typeof descriptions => {
      if (orphans.has(controller.productHandle)) {
        // The RC link hook dereferences a missing first sibling before its mapped throw.
        return selection?.state === 'disabled' && controller.parent?.readChildren()[0] === controller
          ? 'missing-sibling' : 'orphan';
      }
      const link = links.get(controller.productHandle);
      if (link == null || branch.linkTargetOpen) return 'unknown';
      // The compiler matches a canonical resource name. The runtime forwards the
      // factory only to an actual If, not an app-owned controller of that name.
      if (branch.linked) {
        const view = runtimeRendering.readSyntheticControllerForOwnerInstructionUnderController(branch.productHandle, controller);
        const firstChild = frameworkTemplateControllerSemanticsForController(store, view?.readChildren()[0] ?? null);
        return firstChild?.controllerName === BuiltInTemplateControllerName.If ? 'linked' : 'unknown';
      }
      return link.targetController.parent?.productHandle === controller.parent?.productHandle ? 'terminal' : 'continuation';
    }));
    const value = selection == null || selection.state === 'unknown' || outcomes.size !== 1
      ? 'unknown' : [...outcomes][0]!;
    observations.push({
      rule,
      filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start,
      end: source.sourceSpan.end,
      state: value === 'unknown' ? 'unknown' : 'known',
      value,
      message: descriptions[value],
    });
  }
  return observations;
}
