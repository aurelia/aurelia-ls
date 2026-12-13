import assert from 'node:assert/strict';

// One outcome per dimension, not a count of downstream DOM assertions.
// The positive goal may succeed AND an independently working flow may break.
export function measureEffect(task, checks) {
  const observed = new Map(checks.map(row => [row.id, row.passed]));
  assert.equal(observed.size, checks.length, 'Duplicate measurement');
  const goals = ['implementation', ...task.goals];
  const safeguards = ['typescript:.', ...task.safeguards];
  const measured = [...goals, ...safeguards];
  assert.equal(new Set(measured).size, measured.length, 'A check must have a single role');
  const missed = goals.filter(id => observed.get(id) === false);
  const harms = safeguards.filter(id => observed.get(id) === false);
  const unverified = measured.filter(id => !observed.has(id));
  // A protected-file or dependency intervention is recorded independently;
  // never infer that the app passed or regressed from a skipped browser run.
  for (const id of ['workspace', 'installed-dependencies', 'scope', 'runtime']) {
    if (observed.get(id) === false) unverified.push(id);
  }
  const unknown = ids => ids.some(id => !observed.has(id)) || observed.get('runtime') === false;
  return {
    essential: missed.length ? false : unknown(goals) ? null : true,
    harmful: harms.length ? true : unknown(safeguards) ? null : false,
    missed, harms, unverified,
  };
}
