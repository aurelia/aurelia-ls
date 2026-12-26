import { expect, test, vi } from 'vitest';
import {
  CheckerExpressionTypeEvaluationCache,
  CheckerExpressionTypeOpen,
  CheckerExpressionTypeOpenKind,
} from '../src/type-system/expression-type-evaluation.js';

function open(name: string) {
  return new CheckerExpressionTypeOpen(CheckerExpressionTypeOpenKind.MissingMember, 'AccessScope', name);
}

test('cache markers distinguish live entries from hits, replacements and stale retries', () => {
  const cache = new CheckerExpressionTypeEvaluationCache();
  const key = 'checker-expression-type:items:iterator-value:owner:person:contextual:row';
  const bucket = 'member-owner:contextual';
  const before = cache.mark();
  const first = cache.readOrEvaluate(key, () => open('first'));
  const replacement = cache.write(key, open('replacement'));
  expect(cache.readOrEvaluate(key, () => first)).toBe(replacement);
  const marker = cache.mark();
  expect(cache.snapshotSince(before)).toEqual({
    entries: 1, hits: 1, misses: 1, stale: 0, writes: 2,
    entriesByBucket: { [bucket]: 1 },
    hitsByBucket: { [bucket]: 1 },
    missesByBucket: { [bucket]: 1 },
    staleByBucket: {},
    writesByBucket: { [bucket]: 2 },
  });

  // Eviction precedes evaluation: even a nested observer must see the absence.
  expect(cache.readOrEvaluate(key, () => {
    expect(cache.read(key)).toBeNull();
    expect(cache.snapshot().entriesByBucket).toEqual({});
    return first;
  }, () => false)).toBe(first);
  expect(cache.snapshotSince(marker)).toEqual({
    entries: 0, hits: 0, misses: 1, stale: 1, writes: 1,
    entriesByBucket: {}, hitsByBucket: {},
    missesByBucket: { [bucket]: 1 },
    staleByBucket: { [bucket]: 1 },
    writesByBucket: { [bucket]: 1 },
  });
  expect(marker.entriesByBucket).toEqual({ [bucket]: 1 });
  expect(before.entriesByBucket).toEqual({});
});

test('failed and reentrant checks only remove a live entry once', () => {
  const cache = new CheckerExpressionTypeEvaluationCache();
  const fail = (): never => { throw new Error('not available'); };
  const key = 'let:a';
  const first = cache.write(key, open('first'));
  cache.write('let:b', open('second'));
  const before = cache.mark();
  expect(() => cache.readOrEvaluate(key, fail, fail)).toThrow('not available');
  expect(cache.read(key)).toBe(first);
  expect(cache.snapshot().entriesByBucket).toEqual({ let: 2 });

  expect(() => cache.readOrEvaluate(key, fail, () => {
    expect(() => cache.readOrEvaluate(key, fail, () => false)).toThrow('not available');
    return false;
  })).toThrow('not available');
  expect(cache.read(key)).toBeNull();
  expect(cache.snapshot().entriesByBucket).toEqual({ let: 1 });
  expect(cache.snapshotSince(before)).toEqual({
    entries: 0, hits: 0, misses: 2, stale: 2, writes: 0,
    entriesByBucket: {}, hitsByBucket: {}, missesByBucket: { let: 2 },
    staleByBucket: { let: 2 }, writesByBucket: {},
  });

  // A nested write wins the insertion; the outer write is a replacement.
  cache.readOrEvaluate(key, () => {
    cache.write(key, first);
    return open('final');
  });
  expect(cache.snapshot().entriesByBucket).toEqual({ let: 2 });
  expect(cache.snapshotSince(before).entriesByBucket).toEqual({});
});

test('a different bucket can gain an entry even when total membership stays flat', () => {
  const cache = new CheckerExpressionTypeEvaluationCache();
  const first = cache.write('let:a', open('first'));
  const marker = cache.mark();
  expect(() => cache.readOrEvaluate('let:a', () => {
    cache.write('let:b:contextual:row', first);
    throw new Error('incomplete');
  }, () => false)).toThrow('incomplete');
  expect(cache.snapshot().entriesByBucket).toEqual({ 'let:contextual': 1 });
  expect(cache.snapshotSince(marker)).toMatchObject({
    entries: 0,
    entriesByBucket: { 'let:contextual': 1 },
    staleByBucket: { let: 1 },
  });
});

test('growing template profiles count buckets without walking the cached evaluations', () => {
  const cache = new CheckerExpressionTypeEvaluationCache();
  const entries = cache['evaluations'];
  const scans = [
    vi.spyOn(entries, 'keys'),
    vi.spyOn(entries, 'values'),
    vi.spyOn(entries, 'entries'),
    vi.spyOn(entries, 'forEach'),
    vi.spyOn(entries, Symbol.iterator),
  ];
  const value = open('shared');
  for (let i = 0; i < 16; i++) {
    const marker = cache.mark();
    cache.write(`let:${i}`, value);
    cache.write(`checker-expression-type:${i}:iterator-item`, value);
    cache.write(`checker-expression-type:${i}:scope:template-controller:if`, value);
    cache.write(`checker-expression-type:${i}`, value);
    cache.write(`other:${i}`, value);
    cache.write(`other:${i}:new`, value);
    expect(Object.entries(cache.snapshotSince(marker).entriesByBucket)).toEqual([
      ['other', 2], ['binding-expression', 1], ['iterator', 1], ['let', 1], ['template-controller', 1],
    ]);
  }
  expect(cache.snapshot().entries).toBe(96);
  for (const scan of scans) expect(scan).not.toHaveBeenCalled();
});
