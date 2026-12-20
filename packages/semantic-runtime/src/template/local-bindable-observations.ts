import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import type { BindableDefinition } from '../resources/bindable-definition.js';
import { CustomElementTemplateModuleRole } from '../resources/custom-element-definition.js';
import { TemplateCompilerIssueKind } from './compiler-issue.js';
import { LocalBindableNames, localBindableRule } from './local-bindable-names.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Successful local extraction moves bindables to their child definition.
 * A rejection instead leaves the failing declaration on the owner. Pair
 * the two outcomes by the authored token, never the transient product. */
export function collectLocalBindableObservations(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const { compilerWorld, compiledTemplate, definition } = resource.compilation;
  const rows: SemanticFrameworkObservation[] = [];
  const state = compilerWorld.frameworkRules?.find(row => row.id === localBindableRule)?.state;
  function report(handle: AddressHandle | null, rejected: boolean, message: string) {
    const source = authoredSourceAddressForAnchorHandle(store, handle);
    if (source?.sourceSpan == null || source.sourceFile == null) return;
    const known = state === 'enabled' || state === 'disabled';
    rows.push({
      rule: localBindableRule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end,
      state: known ? 'known' : 'unknown',
      value: !known ? 'unknown' : rejected ? 'AUR0712' : 'accepted',
      message: known ? message : 'Cannot verify local bindable uniqueness. Check the template compiler for this app.',
    });
  }
  for (const issue of compiledTemplate.issues) {
    if (issue.issueKind === TemplateCompilerIssueKind.LocalTemplateBindableDuplicate) {
      report(issue.sourceAddressHandle, true, 'AUR0712: ' + issue.message);
    }
  }
  if (definition.template?.moduleRole === CustomElementTemplateModuleRole.LocalTemplate) {
    const occupied = new LocalBindableNames<BindableDefinition>(true);
    for (const field of definition.bindables) {
      if (occupied.add(field.name, field.attribute, field, field)) {
        report(field.attributeSourceAddressHandle ?? field.nameSourceAddressHandle, false,
          `The local element "${definition.name}" accepts a second binding for "${field.attribute}".`);
      }
    }
  }
  return rows;
}
