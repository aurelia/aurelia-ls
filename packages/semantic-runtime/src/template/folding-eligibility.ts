import { parseHtmlDocumentDraft } from './html-parse-materializer.js';
import { HtmlIrNodeKind } from './html-ir.js';
import { TemplateRecoveryPolicy } from './parse-context.js';

/**
 * Negative only, for the current text of an external HTML editor. A line
 * break outside an element cannot produce an element folding range. This
 * says nothing about template admission or positive folding candidates.
 */
export function mayHaveTemplateFolds(text: string): boolean {
  // Don't pay a full parse for a large or potentially remapped source.
  if (text.length > 32_768) return true;
  if (!/[\r\n]/u.test(text)) return false;
  if (/<(?:import|require|template)|as-custom-element/iu.test(text)) return true;
  const draft = parseHtmlDocumentDraft(text, TemplateRecoveryPolicy.Strict);
  if (draft.recoveries.length) return true;
  // Descendant spans are contained in the root element's authored span.
  return draft.rootNodes.some(node => node.nodeKind === HtmlIrNodeKind.Element
    && /[\r\n]/u.test(text.slice(node.start, node.end)));
}
