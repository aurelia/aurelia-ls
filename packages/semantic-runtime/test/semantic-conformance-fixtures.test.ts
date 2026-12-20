import path from 'node:path';
import { expect, test } from 'vitest';
import { runConformanceAssertions } from '../scripts/semantic-conformance-fixtures.mjs';
import { parseConformanceArgs, selectAssertions } from '../scripts/semantic-conformance-selection.mjs';

const root = path.resolve(import.meta.dirname, '..');
const rows = [
  { id: 'keep/first', fixture: 'left/card' },
  { id: 'keep/peer', fixture: 'right/card' },
  { id: 'keep/catalog', assertionKind: 'query-catalog-expectations' },
  { id: 'keep/revisit', fixture: 'left/nested/../card/' },
  { id: 'keep/end', fixture: 'end' },
  { id: 'other/peer', fixture: 'right/card' },
];

type OpenFixture = () => Promise<{ answers: Map<string, unknown> }>;

test('the last selected visit releases the fixture without regrouping or losing earlier answers', async () => {
  const selected = selectAssertions(rows, parseConformanceArgs(['--id', 'keep/']).filters);
  const events: string[] = [];
  const create = ({ workspaceRoot }: { workspaceRoot: string }) => {
    const name = path.relative(root, workspaceRoot).replaceAll('\\', '/');
    events.push('open ' + name);
    return { retireWorkspaceIncarnation() { events.push('retire ' + name); } };
  };
  const retained: Map<string, unknown>[] = [];
  const results = await runConformanceAssertions(selected, root, create,
    async ({ id }: { id: string }, open: OpenFixture) => {
      events.push(id);
      if (id === 'keep/catalog') return id;
      const { answers } = await open();
      expect((await open()).answers).toBe(answers);
      if (id === 'keep/revisit') {
        expect(answers.get('same query')).toBe('keep/first');
        expect(retained[1]?.size).toBe(0);
      } else {
        expect(answers.size).toBe(0);
        answers.set('same query', id);
      }
      retained.push(answers);
      return id;
    });
  expect(results).toEqual(['keep/first', 'keep/peer', 'keep/catalog', 'keep/revisit', 'keep/end']);
  expect(events).toEqual([
    'keep/first', 'open left/card',
    'keep/peer', 'open right/card', 'retire right/card',
    'keep/catalog',
    'keep/revisit', 'retire left/card',
    'keep/end', 'open end', 'retire end',
  ]);
  expect(retained.map(cache => cache.size)).toEqual([0, 0, 0, 0]);
});

test('an aborted check releases all live fixtures and preserves the original error', async () => {
  const failure = new Error('incomplete page evidence');
  const retired: string[] = [];
  const create = ({ workspaceRoot }: { workspaceRoot: string }) => ({
    retireWorkspaceIncarnation() { retired.push(workspaceRoot); },
  });
  await expect(runConformanceAssertions(rows, root, create,
    async ({ id }: { id: string }, open: OpenFixture) => {
      await open();
      if (id === 'keep/peer') throw failure;
    })).rejects.toBe(failure);
  expect(retired).toEqual([path.join(root, 'left/card'), path.join(root, 'right/card')]);
});

test('a failed creation can be reported by the assertion without poisoning a later visit', async () => {
  let attempts = 0;
  let releases = 0;
  const create = async () => {
    if (++attempts === 1) throw new Error('cannot open');
    return { retireWorkspaceIncarnation() { releases++; } };
  };
  const results = await runConformanceAssertions([rows[0], rows[3]], root, create,
    async (_row: unknown, open: OpenFixture) => open().then(() => 'ok', (error: Error) => error.message));
  expect(results).toEqual(['cannot open', 'ok']);
  expect(releases).toBe(1);
});
