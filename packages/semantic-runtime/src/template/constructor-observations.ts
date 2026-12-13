import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { ExpressionParseResultInspector } from '../expression/parse-result-inspection.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { resourceLocalAuthoredTemplateExpressionParses } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Rejected expressions have no binding: compare the selected parser's own closed subtrees. */
export function collectConstructorObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rule = 'constructor-terminator';
  const selected = resource.compilation.compilerWorld.frameworkRules?.find(row => row.id === rule);
  const seen = new Set<string>();
  for (const parse of resourceLocalAuthoredTemplateExpressionParses(store, resource)) {
    const accepted = ExpressionParseResultInspector.isCompleted(parse.result);
    for (const { span } of ExpressionParseResultInspector.nestedBareConstructors(parse.result)) {
      const source = authoredSourceAddressForAnchorHandle(store, parse.sourceAddressHandle);
      if (source?.sourceSpan == null || source.sourceFile == null || span.file?.id !== source.sourceFile.handle
        || span.start < source.sourceSpan.start || span.end > source.sourceSpan.end) continue;
      const key = `${span.file.id}:${span.start}:${span.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const known = selected?.state === (accepted ? 'enabled' : 'disabled');
      rows.push({
        rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
        start: span.start, end: span.end,
        state: known ? 'known' : 'unknown',
        value: !known ? 'unknown' : accepted ? 'accepted' : 'AUR0167',
        message: !known ? 'Cannot verify this bare constructor. Check the expression parser and surrounding syntax.'
          : accepted ? 'The parser preserves the enclosing delimiter after this bare constructor.'
            : 'The parser consumes the enclosing delimiter (AUR0167). Add () to the constructor.',
      });
    }
  }
  return rows;
}
