import type { SemanticRuntimeAnswer, SemanticTemplateCompletionResult, SemanticTemplateCursorInfoResult } from './contracts.js';

// Only the editor adapter may project a cursor before proof. Keep this
// capability out of the public runtime facade and normal managed callbacks.
export const presentEditorCursor = Symbol('present-editor-cursor');

export type CursorPresentation =
  | { kind: 'hover'; answer: Pick<SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>, 'result' | 'selection' | 'value'> }
  | { kind: 'completion'; answer: Pick<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>, 'result' | 'value'> };
