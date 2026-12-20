// Only fixture operations. Never replay a file path, script, command line
// or opaque continuation supplied in a report.
const changes = {
  day: ['provider', 'day'], night: ['provider', 'night'], detach: ['provider', 'detached'],
  rename: ['script', 'leader'], undoRename: ['script', 'driver'],
  repair: ['view', 'leader'], undoRepair: ['view', 'driver'],
  preserve: ['preserve', true], follow: ['preserve', false],
  rekey: ['project', '@dispatch/relief'], undoRekey: ['project', '@dispatch/night'],
};
const extra = {
  semantic: [], browser: [], migration: ['hold', 'page'], editor: ['open', 'draft', 'close'],
  topology: ['extend', 'undoExtend'],
};
export const profiles = Object.freeze(Object.keys(extra));
export const defaultHistory = Object.freeze({ seed: 1336, length: 10 });

export function initialState() {
  return {
    provider: 'day', script: 'driver', view: 'driver', preserve: false, project: '@dispatch/night',
    open: false, dirty: false, held: false,
  };
}

/** Project the intended move, not what the filesystem or tool reported.
 * Bind callers to the session that issued their inputs. Repeated assignments
 * are legal for replay even when the generator prefers a state change. */
export function advance(state, step) {
  if (Object.hasOwn(changes, step)) {
    const [field, next] = changes[step];
    return { ...state, [field]: next };
  }
  switch (step) {
    case 'inspect': return state;
    case 'restart': return { ...state, open: false, dirty: false, held: false };
    case 'open': return !state.open && state.provider !== 'detached' ? { ...state, open: true } : null;
    case 'draft': return state.open ? { ...state, dirty: true } : null;
    case 'close': return state.open ? { ...state, open: false, dirty: false } : null;
    case 'hold': return state.provider !== 'detached' ? { ...state, held: true } : null;
    case 'page': return state.held ? state : null;
    case 'extend': return { ...state, extended: true };
    case 'undoExtend': return { ...state, extended: false };
    default: return null;
  }
}

export function validHistory(profile, steps) {
  if (!profiles.includes(profile) || !Array.isArray(steps)) return false;
  let state = initialState(), observed = false;
  for (const step of steps) {
    if (typeof step !== 'string' || !(Object.hasOwn(changes, step) || step === 'inspect'
      || step === 'restart' || extra[profile].includes(step))) return false;
    state = advance(state, step);
    if (!state) return false;
    observed ||= step === 'inspect' || step === 'page' || step === 'hold';
  }
  return observed;
}

// Fixed-width PRNG for portable fixture choices. A recorded action trace,
// rather than the seed, is the long-term replay format.
function randomSource(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new RangeError('Expected a uint32 seed');
  return count => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let word = Math.imul(seed ^ (seed >>> 15), seed | 1);
    word ^= word + Math.imul(word ^ (word >>> 7), word | 61);
    return Math.floor((((word ^ (word >>> 14)) >>> 0) / 0x1_0000_0000) * count);
  };
}

export function generateHistory(profile, seed, length) {
  if (!profiles.includes(profile)) throw new Error('Unknown history profile: ' + profile);
  if (!Number.isSafeInteger(length) || length < 1) throw new RangeError('Expected a positive history length');
  const choose = randomSource(seed);
  let state = initialState();
  const steps = [];
  while (steps.length < length) {
    const last = steps.length + 1 === length;
    const choices = ['inspect'];
    if (profile === 'migration' && state.held) choices.push('page', 'page');
    if (!last) {
      choices.push('restart', 'inspect');
      for (const [step, [field, next]] of Object.entries(changes)) {
        if (state[field] !== next) choices.push(step);
      }
      for (const step of extra[profile]) {
        if (step === 'page' || (step === 'draft' && state.dirty) || !advance(state, step)) continue;
        if ((step === 'extend' && state.extended) || (step === 'undoExtend' && !state.extended)) continue;
        choices.push(step, step, step);
      }
      // Relink while a reader is live. Preserve other histories too:
      // editing the inactive package first is a different experiment.
      if (state.held || state.open) choices.push(state.provider === 'night' ? 'day' : 'night');
    }
    const step = choices[choose(choices.length)];
    state = advance(state, step);
    steps.push(step);
  }
  return steps;
}

/** Independent disk-only route to the selected endpoint. Do not copy
 * drafts or reuse an issued page from the other process. */
export function canonicalSteps(state) {
  const start = initialState();
  return Object.entries(changes)
    .filter(([, [field, value]]) => start[field] !== value && state[field] === value)
    .map(([step]) => step);
}
