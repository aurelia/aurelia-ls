interface MappedEdit {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly label: string;
}

/** Compare one document's already validated offsets. Neither edit order nor
 * the order of reported pairs should depend on where edits occur in the file. */
export function workspaceEditConflictFailures(uri: string, edits: readonly MappedEdit[]): string[] {
  if (edits.length < 2) return [];

  // Insertions sort before spans starting at the same offset. A span then
  // conflicts with exactly the following rows starting strictly before its
  // end. An insertion conflicts only with more insertions at that offset.
  const ordered = edits.map(({ startOffset: start, endOffset: end }, index) => ({ start, end, index }));
  ordered.sort((a, b) => a.start - b.start || a.end - b.end);
  const bySecond: (number[] | undefined)[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const left = ordered[i]!;
    for (let j = i + 1; j < ordered.length; j++) {
      const right = ordered[j]!;
      if (left.start === left.end ? right.end !== left.end : right.start >= left.end) break;
      const first = Math.min(left.index, right.index);
      const second = Math.max(left.index, right.index);
      (bySecond[second] ??= []).push(first);
    }
  }
  if (bySecond.length === 0) return [];

  // Traverse original second indices in order so each first index receives
  // its partners in order, without sorting the (potentially quadratic) output.
  const byFirst: string[][] = [];
  for (const [second, firsts] of bySecond.entries()) {
    if (!firsts) continue;
    const right = edits[second]!;
    for (const first of firsts) {
      const left = edits[first]!;
      const pair = `Edits ${JSON.stringify(left.label)} and ${JSON.stringify(right.label)} in ${uri}`;
      const message = left.startOffset === left.endOffset && right.startOffset === right.endOffset
        ? `${pair} are duplicate insertions at offset ${left.startOffset}.`
        : `${pair} overlap; workspace edits must use disjoint half-open ranges.`;
      (byFirst[first] ??= []).push(message);
    }
  }
  return byFirst.flat();
}
