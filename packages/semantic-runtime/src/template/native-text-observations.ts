import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { HtmlElement, HtmlNamespaceKind } from './html-ir.js';
import { HydrateElementInstruction, InterpolationInstruction, TextBindingInstruction } from './instruction-ir.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** The same hole has a different instruction owner across #2563. Join on its published source,
 * not on instruction order (one element instruction can account for several text holes). */
export function collectNativeTextObservations(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const { html, compilerWorld, compiledTemplate } = resource.compilation;
  const elements = html.nodes.filter(node =>
    node instanceof HtmlElement && (node.tagName === 'textarea' || node.tagName === 'title'));
  if (!elements.length) return [];
  const rule = 'native-text';
  const state = compilerWorld.frameworkRules?.find(row => row.id === rule)?.state;
  const rows: SemanticFrameworkObservation[] = [];
  const custom = new Set(compiledTemplate.instructions.flatMap(instruction =>
    instruction instanceof HydrateElementInstruction ? [instruction.node.productHandle] : []));
  for (const element of elements) {
    if (!(element instanceof HtmlElement) || custom.has(element.productHandle)
      || element.namespace !== HtmlNamespaceKind.Html) continue;
    const children = new Set(element.children.map(child => child.productHandle));
    for (const instruction of compiledTemplate.instructions) {
      const native = instruction instanceof InterpolationInstruction && instruction.isTextContent === true
        && instruction.node.productHandle === element.productHandle;
      const holes = native ? instruction.textContentSources
        : instruction instanceof TextBindingInstruction && children.has(instruction.node.productHandle)
          ? [instruction.sourceAddressHandle] : null;
      if (holes == null) continue;
      for (const handle of holes) {
        const source = authoredSourceAddressForAnchorHandle(store, handle);
        if (source?.sourceSpan == null || source.sourceFile == null) continue;
        const known = state === (native ? 'enabled' : 'disabled');
        const tag = '<' + element.tagName + '>';
        rows.push({
          rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
          start: source.sourceSpan.start, end: source.sourceSpan.end,
          state: known ? 'known' : 'unknown',
          value: !known ? 'unknown' : native ? 'element-content' : 'text-node',
          message: !known ? 'Cannot verify ' + tag + ' interpolation. Check the template compiler and runtime-html pair.'
            : native ? tag + ' interpolation targets the element’s text content. Each expression keeps its own content binding.'
              : tag + ' interpolation targets individual text nodes.',
        });
      }
    }
  }
  return rows;
}
