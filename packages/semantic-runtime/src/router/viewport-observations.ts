import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { HtmlElement } from '../template/html-ir.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { routerProviderProblem } from './imperative.js';
import { routerInterpretation } from './interpretation.js';
import type { RouterOptionsModel } from './model.js';

/** #2413 changed the insertion point of a routed component, not route selection.
 * Start at actual router viewport controllers (including as-element), not a tag
 * name or a containerless flag on the component routed into an ordinary viewport. */
export function routerViewportObservations(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
): readonly SemanticFrameworkObservation[] {
  const viewports = app.routeRuntimeTopology.readViewports();
  if (viewports.length === 0) return [];
  const controllers = new Set(viewports.map(viewport => viewport.controllerProductHandle));
  const providers = new Map<RouterOptionsModel, string | null>();
  const observations: SemanticFrameworkObservation[] = [];
  for (const resource of app.templates.resources) {
    const root = resource.compilation.compilerWorld.world.appRoot;
    if (root == null) continue;
    const options = app.routerOptions.readRouterOptionsForAppRoot(root);
    if (options == null) continue;
    for (const controller of resource.runtimeAnalysis.runtimeRendering.controllers) {
      if (!controllers.has(controller.productHandle) || controller.instructionProductHandle == null) continue;
      const instruction = store.readProductDetail(TemplateProductDetails.Instruction, controller.instructionProductHandle);
      if (!(instruction instanceof HydrateElementInstruction) || !instruction.containerless || instruction.node.productHandle == null) continue;
      const host = store.readProductDetail(TemplateProductDetails.HtmlNode, instruction.node.productHandle);
      if (!(host instanceof HtmlElement)) continue;
      const flag = host.attributes.find(attribute => attribute.rawName?.toLowerCase() === 'containerless');
      const source = authoredSourceAddressForAnchorHandle(store, flag?.addressHandle ?? null);
      if (source?.sourceFile == null || source.sourceSpan == null) continue;
      const filePath = sourceFileAddressHostPath(app.project.workspaceRootDir, source.sourceFile);
      if (app.project.sourceOwnership.admissionForHostPath(filePath) == null) continue;
      if (!providers.has(options)) providers.set(options, options.registrationProblem ?? routerProviderProblem(app, options));
      const rules = routerInterpretation(options.activeProfile);
      const problem = providers.get(options) ?? (rules == null ? 'No supported router version at this registration.' : null);
      const mounted = rules?.containerlessViewport;
      observations.push({
        rule: 'router.containerless-viewport', filePath, start: source.sourceSpan.start, end: source.sourceSpan.end,
        state: problem == null ? 'known' : 'unknown',
        value: problem ?? (mounted ? 'render-location' : 'host-append'),
        message: `${rules?.label ?? 'Unresolved router'}: ${problem ?? (mounted
          ? 'The router inserts content at the containerless viewport’s render location.'
          : 'Mounting content in this containerless viewport can fail because the router tries to append to a comment.')}`,
      });
    }
  }
  return observations;
}
