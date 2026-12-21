import {
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageResult,
} from '@aurelia-ls/semantic-runtime';

/** The runtime validates its own pages. A transport projection can also lose
 * its selection or reject a cursor for *its* collection. Retain the basis,
 * never the borrowed page, payload, omissions or runtime follow-ups. */
export function invalidProjection<T>(
  basis: SemanticRuntimeAnswer<unknown>, summary: string, value: T, page: SemanticRuntimePageResult | null = null,
): SemanticRuntimeAnswer<T> {
  const { diagnosticOmissions: _omissions, continuations: _calls, ...envelope } = basis;
  return {
    ...envelope, result: Result.Invalid, selection: Selection.NotApplicable, coverage: Coverage.NotApplicable,
    summary, page, value,
  };
}

// A totals-only page may issue a cursor at row zero. Resume with the
// issuer's ordinary size rather than producing another totals-only call.
export function nextPage(page: SemanticRuntimePageResult | null | undefined, defaultSize: number) {
  return page?.nextCursor == null || page.cursorProblem ? null
    : { size: page.size || defaultSize, cursor: page.nextCursor };
}

export function pageCall<T extends object>(
  name: string, selector: T, page: SemanticRuntimePageResult | null | undefined, defaultSize: number,
) {
  const next = nextPage(page, defaultSize);
  return next ? { name, arguments: { ...selector, page: next } } : null;
}
