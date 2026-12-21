import type { SemanticSourceReference } from './source-reference.js';

/** Dependency evidence before project editability, overlap and source text checks. */
export interface DependencyOccurrence {
  readonly kind: 'computed' | 'observation';
  readonly source: SemanticSourceReference;
  /** A proven old-name slice, an unresolved dependency, or a destination that the rename would capture. */
  readonly state: 'exact' | 'uncertain' | 'capture';
  readonly reason?: string;
}
