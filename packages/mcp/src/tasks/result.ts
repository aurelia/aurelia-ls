import {
  SemanticRuntimeAnswerResult as Result,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { pageCall } from '../continuation.js';
import { oneLine } from '../router-migration.js';
import type { TaskWorkspace } from './scope.js';

export interface TaskResult {
  readonly answer: SemanticRuntimeAnswer<unknown>;
  readonly text: string;
}

export function finishSourceTask(
  name: string, input: TaskWorkspace, projectKey: string,
  answer: SemanticRuntimeAnswer<unknown>, value: object = {}, lines: string[] = [], heading?: string,
): TaskResult {
  const { page, summary, coverage, selection, result } = answer;
  const valid = result === Result.Answered;
  const nextCall = valid ? pageCall(name, { ...input, projectKey }, page, 8) : null;
  const text = [
    heading ?? `Saved projectKey=${projectKey} · ${result} · selection=${selection} · coverage=${coverage}.`,
    summary,
    ...(valid ? lines : []),
    ...(page == null || (heading && !page.totalRows) ? [] : [
      `Page: ${page.returnedRows} of ${page.totalRows} rows shown.`
        + (page.cursor != null && page.exhausted && valid ? ' End of this list.' : ''),
    ]),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ].map(oneLine).join('\n');
  return { answer: { ...answer, value: { ...(valid ? value : {}), nextCall } }, text };
}
