import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { expiredPage, issuedNextPage, matches } from './migration.mjs';

test('a live rule needs both readings and the exact physical site, not just agreement across pages', () => {
  const file = path.resolve('day/shift.html');
  const site = { rule: 'array-index-resubscribe', start: 17, end: 25 };
  const row = { rule: site.rule, source: { filePath: file, start: 17, end: 25 },
    status: 'unchanged', before: 'read', after: 'read' };
  assert(matches([row], file, [site]));
  for (const change of [{ before: undefined, after: undefined }, { before: '', after: '' },
    { status: 'changed' }, { after: 'different' }, { source: { ...row.source, end: 26 } },
    { source: { ...row.source, filePath: path.resolve('night/shift.html') } }]) {
    assert(!matches([{ ...row, ...change }], file, [site]));
  }
});

test('a malformed or substituted page is not evidence that the workspace invalidated a real cursor', () => {
  const first = { arguments: { page: { size: 1 } } };
  const nextCall = { arguments: { page: { size: 1, cursor: 'issued' } } };
  const answer = { page: { size: 1, returnedRows: 1, nextCursor: 'issued' }, rows: [{}], nextCall };
  assert(issuedNextPage(first, answer));
  for (const change of [{ nextCursor: 'other' }, { size: 2 }, { returnedRows: 0 }]) {
    assert(!issuedNextPage(first, { ...answer, page: { ...answer.page, ...change } }));
  }
  const page = { cursor: 'issued', returnedRows: 0, cursorProblem: { kind: 'stale' } };
  const expired = { result: 'invalid', page };
  assert(expiredPage(nextCall, expired));
  for (const change of [{ cursorProblem: null }, { cursorProblem: { kind: 'malformed' } }, { cursor: 'other' }]) {
    assert(!expiredPage(nextCall, { ...expired, page: { ...page, ...change } }));
  }
  assert(!expiredPage(nextCall, { ...expired, result: 'answered', selection: 'absent' }));
  assert(!expiredPage(nextCall, { ...expired, rows: [{}] }));
  assert(!expiredPage(nextCall, { ...expired, nextCall }));
});
