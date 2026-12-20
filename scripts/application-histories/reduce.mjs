import { isDeepStrictEqual } from 'node:util';

function copy(value) {
  const snapshot = JSON.parse(JSON.stringify(value));
  if (!isDeepStrictEqual(snapshot, value)) throw new TypeError('Expected lossless JSON data.');
  return snapshot;
}

function observation(value) {
  const result = copy(value);
  if (!['pass', 'fail', 'invalid', 'unavailable'].includes(result?.status)) {
    throw new TypeError('Replay must return a status.');
  }
  if (result.status === 'fail' && !(typeof result.signature === 'string' && result.signature.trim())) {
    throw new TypeError('A failure needs a non-empty signature.');
  }
  return {
    status: result.status,
    ...(result.status === 'fail' ? { signature: result.signature } : {}),
    ...(Object.hasOwn(result, 'evidence') ? { evidence: result.evidence } : {}),
  };
}

/**
 * Replay ordered JSON actions, deleting chunks and finally individual actions.
 * replay(steps, {trial, phase}) owns a fresh workspace and its cleanup, and
 * returns {status, signature?, evidence?} as plain JSON. A failure's exact
 * signature must identify the violated promise, not a random path or step
 * number. Mark a missing prerequisite (e.g. no earlier issuer) invalid.
 * A missing observation, setup failure or timeout is unavailable, not a pass.
 *
 * Example: reduceHistory(['hold', 'save', 'read'], replay) where replay
 * reports {status: 'fail', signature: 'saved-page:stale-plan-accepted'}
 * only after issuing, holding, then actually following that plan.
 *
 * The budget counts calls, including confirmations and a fresh final replay.
 * Minimal means no valid single deletion reproduced this signature, not that
 * every shorter subsequence has been tried. Trial indices are zero-based in
 * the original input, so repeated actions remain distinct.
 */
export async function reduceHistory(steps, replay, { maxTrials = 96, confirmations = 2, expectedSignature } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) throw new TypeError('Expected a non-empty history.');
  if (typeof replay !== 'function') throw new TypeError('Expected a replay function.');
  for (const [name, value] of Object.entries({ maxTrials, confirmations })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(name + ' must be a positive integer.');
  }
  const original = copy(steps);
  const trials = [];
  const observed = new Map();
  let indices = original.map((_, i) => i);
  let signature = expectedSignature ?? null;
  if (signature !== null) {
    if (typeof signature !== 'string' || !signature.trim()) throw new TypeError('Expected a failure signature.');
    // An exploratory failure already exists. The first independent replay
    // must not silently switch to reducing another defect on the same input.
    observed.set(JSON.stringify(original), { status: 'fail', signature });
  }
  const actions = selected => selected.map(i => original[i]);
  const finish = status => ({
    status, minimal: status === 'minimal', signature, original,
    smallest: copy(actions(indices)), indices, trials, maxTrials, confirmations,
  });

  async function check(selected, phase) {
    const input = actions(selected);
    const key = JSON.stringify(input);
    let result;
    for (let i = 0; i < confirmations; i++) {
      if (trials.length === maxTrials) return { stop: 'exhausted' };
      const trial = trials.length + 1;
      try {
        result = observation(await replay(copy(input), { trial, phase }));
      } catch (error) {
        result = { status: 'unavailable', evidence: { error: String(error) } };
      }
      trials.push({ ...result, trial, phase, indices: selected });
      if (result.status === 'unavailable') return { stop: 'unavailable' };
      // Compare outcomes even across different deletions of duplicate
      // actions. Never use a cached verdict instead of replaying the input.
      const prior = observed.get(key);
      if (prior && (prior.status !== result.status || prior.signature !== result.signature)) {
        return { stop: 'unstable' };
      }
      observed.set(key, result);
    }
    return result;
  }

  const first = await check(indices, 'original');
  if (first.stop) return finish(first.stop);
  if (first.status !== 'fail') return finish(first.status === 'invalid' ? 'invalid' : 'not-failing');
  signature = first.signature;

  for (let width = Math.ceil(indices.length / 2); width > 0; width = Math.floor(width / 2)) {
    for (let start = 0; start < indices.length;) {
      // Save trailing singletons for the individual-deletion pass.
      if (width > 1 && start + 1 === indices.length) break;
      const candidate = indices.slice(0, start).concat(indices.slice(start + width));
      const result = await check(candidate, width === 1 ? 'verify' : 'shrink');
      if (result.stop) return finish(result.stop);
      if (result.status === 'fail' && result.signature === signature) {
        indices = candidate;
        // Continue at the same offset for chunks. For single actions, check
        // earlier steps again: the latest removal may make them redundant.
        if (width === 1) start = 0;
      } else {
        start += width;
      }
    }
  }

  const last = await check(indices, 'final');
  return finish(last.stop ?? 'minimal');
}
