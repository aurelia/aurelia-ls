import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { HtmlElement, HtmlNamespaceKind } from '../template/html-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import {
  i18nKeyEvaluationResults,
  i18nTranslationTargetsForKeyEvaluation,
  parseI18nTranslationKeyInterpolation,
} from './key-evaluation-result.js';
import { i18nTranslationBindingGroups } from './translation-binding-groups.js';
import type { I18nTranslationCatalogProjectResult } from './translation-catalog-materialization.js';

/** #2424 changed the content writer, not the normalized textContent target or key lookup. */
export function collectI18nObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
  catalog: I18nTranslationCatalogProjectResult,
): SemanticFrameworkObservation[] {
  if (!catalog.hasMarkupCandidates) return [];
  const rule = 'i18n-text';
  const state = resource.compilation.compilerWorld.frameworkRules?.find(row => row.id === rule)?.state;
  const known = state === 'enabled' || state === 'disabled';
  const rows: SemanticFrameworkObservation[] = [];
  for (const group of i18nTranslationBindingGroups(resource.runtimeAnalysis.runtimeRendering)) {
    if (group.keyBindings.length !== 1 || group.parameterBindings.length !== 0) continue;
    const binding = group.firstBinding;
    if (binding.node.productHandle == null || binding.rawExpression == null
      || parseI18nTranslationKeyInterpolation(binding.rawExpression).kind !== ExpressionParseResultKind.InterpolationAbsent) continue;
    const node = store.readProductDetail(TemplateProductDetails.HtmlNode, binding.node.productHandle);
    if (!(node instanceof HtmlElement) || node.namespace !== HtmlNamespaceKind.Html || node.tagName === 'img') continue;
    // Multi-segment keys can overwrite content or give [html] priority regardless of segment order.
    const results = i18nKeyEvaluationResults(binding.rawExpression);
    const entry = results[0];
    if (entry == null || results.length !== 1 || entry.key.includes(':')) continue;
    const targets = i18nTranslationTargetsForKeyEvaluation(entry, node.tagName);
    if (targets.length !== 1 || targets[0]!.targetKind !== 'text-content') continue;
    const locales = catalog.readMarkupLocales(entry.key);
    if (locales.length === 0) continue;
    const source = authoredSourceAddressForAnchorHandle(store, binding.sourceAddressHandle);
    if (source?.sourceSpan == null || source.sourceFile == null) continue;
    const examples = locales.slice(0, 4).join(', ') + (locales.length > 4 ? ' and others' : '');
    rows.push({
      rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
      start: source.sourceSpan.start, end: source.sourceSpan.end,
      state: known ? 'known' : 'unknown',
      value: !known ? 'unknown' : state === 'enabled' ? 'literal-text' : 'parsed-html',
      message: `The “${entry.key}” catalog entry contains tag-like text or an HTML character reference (${examples}). `
        + (!known ? 'Check which @aurelia/i18n handles this text target.'
          : state === 'enabled' ? 'If selected, the translation is written as literal text. Check the displayed wording.'
            : 'If selected, the translation is parsed as HTML even for this text target.'),
    });
  }
  return rows;
}
