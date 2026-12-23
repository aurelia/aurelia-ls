import { expect, test } from 'vitest';

import { DetailCatalog } from '../src/kernel/detail-catalog.js';

test('detail changes follow live insertion order, not lifetime promotion or the first use of a handle', () => {
  let next = 0;
  const catalog = new DetailCatalog<string, { handle: string; kind: string }>(
    entry => entry.handle, entry => entry.kind, () => next++,
  );
  const first = catalog.add({ handle: 'a', kind: 'old' }, 10);
  const marker = next;
  const second = catalog.add({ handle: 'b', kind: 'current' }, 11);
  const third = catalog.add({ handle: 'c', kind: 'current' }, 12);
  expect(catalog.remove('a')).toBe(first);
  expect(catalog.readMutationOrdinal('a')).toBeNull();
  expect(catalog.readLifetimeOrdinal('a')).toBeNull();
  expect(catalog.remove('a')).toBeNull();
  const replacement = catalog.add({ handle: 'a', kind: 'current' }, 13);
  catalog.promoteLifetimeOrdinal('b', 0);

  expect(catalog.readEntries()).toEqual([second, third, replacement]);
  expect(catalog.readByDetailKind('current')).toEqual([second, third, replacement]);
  expect(catalog.readByDetailKind('old')).toEqual([]);
  expect(catalog.readMutationOrdinal('b')).toBe(marker);
  expect(catalog.readMutationOrdinal('a')).toBe(marker + 3);
  expect(catalog.readEntriesChangedSince(marker)).toEqual([second, third, replacement]);
  expect(catalog.readEntriesChangedSince(marker + 1)).toEqual([third, replacement]);
  expect(catalog.readEntriesChangedSince(next)).toEqual([]);
});

test('bulk disposal unwinds surviving insertions backwards across retention, promotion and reuse', () => {
  const removals: string[] = [];
  let next = 0;
  const catalog = new DetailCatalog<string, string>(
    handle => handle, () => 'detail', () => next++, undefined, handle => removals.push(handle),
  );
  for (const handle of ['a', 'b', 'c', 'd', 'e']) catalog.add(handle, 1);
  catalog.remove('b');
  catalog.add('b', 2);
  catalog.promoteLifetimeOrdinal('d', 0);

  expect(catalog.removeUnretainedAtOrAfterLifetime(1, new Set(['c']))).toBe(3);
  expect(removals).toEqual(['b', 'b', 'e', 'a']);
  expect(catalog.readEntries()).toEqual(['c', 'd']);
  catalog.add('a', 3);
  expect(catalog.removeAtOrAfterLifetime(0)).toBe(3);
  expect(removals.slice(-3)).toEqual(['a', 'd', 'c']);
  expect(catalog.size).toBe(0);
  expect(catalog.readDetailKindCounts().size).toBe(0);
});
