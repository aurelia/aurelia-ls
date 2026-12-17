import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { AddressHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { AuComposeFlushMode, isAuComposeFlushMode, isAuComposeFlushModeTarget } from '../template/au-compose-source.js';
import { CompiledTemplateState } from '../template/compiled-template.js';
import { HtmlElement, type HtmlAttributeReference } from '../template/html-ir.js';
import {
  HydrateElementInstruction, InterpolationInstruction, PropertyBindingInstruction, SetPropertyInstruction,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { isRuntimeAuComposeInstruction } from '../template/runtime-composition-compiler-demand.js';
import { runtimeAttributeName } from '../template/runtime-dom-name.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';

/** Read the compiler's selected host and operations. A similarly named custom
 * element, inert markup, or a spread with no authored key is not a flush site. */
export function observeCompositionRules(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const { compiledTemplate: family, definition, compilerWorld } = resource.compilation;
  const rows: SemanticFrameworkObservation[] = [];
  const rules = compilerWorld.frameworkRules;
  const compose = 'compose-flush-mode';
  const self = 'self-reference-warning';
  const warns = rules?.find(candidate => candidate.id === self)?.state === 'enabled';
  function record(rule: string, address: AddressHandle | null, value: string, message: string): void {
    const source = authoredSourceAddressForAnchorHandle(store, address);
    if (source?.sourceSpan == null || source.sourceFile == null) return;
    const selected = rules?.find(candidate => candidate.id === rule);
    const known = selected != null && selected.state !== 'unknown'
      && family.compiledTemplate.state !== CompiledTemplateState.Invalid;
    rows.push({
      filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end, rule,
      state: known ? 'known' : 'unknown',
      value: known ? value : 'unknown',
      message: known ? message : selected?.state === 'unknown' ? selected.explanation
        : 'No verified compiler output for this site.',
    });
  }
  function attributeName(attribute: HtmlAttributeReference | null): AddressHandle | null {
    return attribute?.productHandle == null ? null
      : store.readProductDetail(TemplateProductDetails.HtmlAttribute, attribute.productHandle)?.nameAddressHandle ?? null;
  }

  for (const instruction of family.instructions) {
    if (!(instruction instanceof HydrateElementInstruction)) continue;
    // The development compiler tests only the root instruction rows. A
    // generated child under if/repeat is not a direct self-reference.
    if (instruction.elementName === definition.name && instruction.node.productHandle != null
      && family.compiledTemplate.targets.some(target => target.htmlNode?.productHandle === instruction.node.productHandle
        && store.readProductDetail(TemplateProductDetails.InstructionSequence, target.instructionSequenceProductHandle)
          ?.instructions.some(entry => entry.productHandle === instruction.productHandle))) {
      const node = store.readProductDetail(TemplateProductDetails.HtmlNode, instruction.node.productHandle);
      if (node instanceof HtmlElement) {
        const asElement = node.attributes.find(attr => attr.rawName != null
          && runtimeAttributeName(attr.rawName, node.namespace) === 'as-element');
        const name = asElement?.productHandle == null ? node.tagNameAddressHandle
          : store.readProductDetail(TemplateProductDetails.HtmlAttribute, asElement.productHandle)?.valueAddressHandle ?? null;
        record(self, name, warns ? 'development-warning' : 'no-warning',
          warns ? 'This name matches the component being compiled. The development compiler warns once per definition about possible recursion.'
            : 'No development compiler warning for this matching name. Recursion can still occur.');
      }
    }
    if (!isRuntimeAuComposeInstruction(store, instruction)) continue;
    for (const handle of instruction.captureSyntaxProductHandles) {
      const captured = store.readProductDetail(TemplateProductDetails.AttributeSyntax, handle);
      if (captured?.target !== 'flush-mode') continue;
      // An ignoreAttr command such as .attr remains captured even on
      // releases with the bindable. Compare the emitted operation itself.
      record(compose, attributeName(captured.attribute), 'captured',
        'AuCompose captures this attribute. A composed target can receive it; it does not control composition timing.');
    }
    for (const handle of instruction.bindableInstructionProductHandles) {
      const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
      if (binding instanceof SetPropertyInstruction || binding instanceof PropertyBindingInstruction) {
        if (!isAuComposeFlushModeTarget(binding.targetProperty)) continue;
      } else if (!(binding instanceof InterpolationInstruction && isAuComposeFlushModeTarget(binding.target))) continue;
      const literal = binding instanceof SetPropertyInstruction ? binding.value : null;
      const invalid = literal != null && !isAuComposeFlushMode(literal);
      record(compose, attributeName(binding.attribute), invalid ? 'AUR0809' : 'bindable',
        invalid ? 'AUR0809: AuCompose rejects this value. Only "sync" and "async" are valid.'
          : 'AuCompose consumes flush-mode instead of forwarding it. '
            + (literal === AuComposeFlushMode.Async ? 'Model changes can be batched.'
              : literal === AuComposeFlushMode.Sync ? 'Changes are handled synchronously.' : 'Verify the bound value and update timing.'));
    }
  }
  return rows;
}
