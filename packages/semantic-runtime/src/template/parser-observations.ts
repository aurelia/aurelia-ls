import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { ArrayLiteralExpression, NewExpression } from '../expression/ast.js';
import { ExpressionParseResultInspector } from '../expression/parse-result-inspection.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { resourceLocalAuthoredTemplateExpressionParses } from './runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';

/** Rejected expressions have no binding: compare the selected parser's own closed subtrees. */
export function collectParserObservations(
  store: KernelStore,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rules = resource.compilation.compilerWorld.frameworkRules;
  const seen = new Set<string>();
  for (const parse of resourceLocalAuthoredTemplateExpressionParses(store, resource)) {
    const accepted = ExpressionParseResultInspector.isCompleted(parse.result);
    const failure = 'activeHole' in parse.result ? parse.result.activeHole : parse.result;
    const code = 'frameworkErrorCode' in failure ? failure.frameworkErrorCode : null;
    for (const node of ExpressionParseResultInspector.parserBoundaries(parse.result)) {
      const { span } = node;
      const rule = node.$kind === 'New' ? 'constructor-terminator' : 'array-literal-context';
      const selected = rules?.find(row => row.id === rule);
      const source = authoredSourceAddressForAnchorHandle(store, parse.sourceAddressHandle);
      if (source?.sourceSpan == null || source.sourceFile == null || span.file?.id !== source.sourceFile.handle
        || span.start < source.sourceSpan.start || span.end > source.sourceSpan.end) continue;
      const key = `${span.file.id}:${span.start}:${span.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const effect = parserEffect(node, selected?.state === 'enabled');
      // A sibling can fail too: do not attribute an unrelated error to this subtree.
      const known = selected != null && selected.state !== 'unknown'
        && (effect.error == null ? accepted : !accepted && code === effect.error);
      rows.push({
        rule, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile),
        start: span.start, end: span.end,
        state: known ? 'known' : 'unknown',
        value: known ? effect.error ?? effect.grouping ?? 'accepted' : 'unknown',
        message: known ? effect.message : 'Check the expression parser and surrounding syntax.',
      });
    }
  }
  return rows;
}

function parserEffect(node: ArrayLiteralExpression | NewExpression, modern: boolean): {
  error?: string; grouping?: 'regrouped' | 'array-destructuring'; message: string;
} {
  if (node.$kind === 'ArrayLiteral') {
    if (modern) return { message: 'The parser recognizes an array literal even when the input contains “ of ”.' };
    return node.legacyIteratorCollision === 'destructuring'
      ? { grouping: 'array-destructuring', message: 'The parser reads the names on the current binding context only and omits holes. Check the actual values and positions.' }
      : { error: 'AUR0170', message: 'AUR0170: the parser mistakes the array for a repeat pattern because the input contains “ of ”.' };
  }
  if (node.legacyConsequence === 'trailing-token') {
    return modern
      ? { error: 'AUR0156', message: 'AUR0156: the parser no longer discards the next token after the bare constructor.' }
      : { message: 'The parser discards the next token after the bare constructor. Check which call or value remains.' };
  }
  if (node.legacyConsequence === 'trailing-operator') {
    return modern
      ? { error: 'AUR0155', message: 'AUR0155: the operator following this constructor needs an operand.' }
      : { message: 'The parser discards the trailing operator after the bare constructor.' };
  }
  if (modern) return { message: 'The parser preserves the following token after this bare constructor.' };
  if (node.legacyConsequence === 'regrouped') {
    return { grouping: 'regrouped', message: 'The parser consumes the following token. Check operator grouping and the number of arguments.' };
  }
  const error = node.legacyConsequence === 'stranded-operand' ? 'AUR0156' : 'AUR0167';
  return { error, message: `The parser consumes the next token (${error}). Add () to the constructor.` };
}
