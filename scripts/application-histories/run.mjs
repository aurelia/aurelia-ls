import { fork } from 'node:child_process';
import { once } from 'node:events';
import { validHistory } from './generate.mjs';
import { reduceHistory } from './reduce.mjs';

async function trial(profile, steps) {
  const child = fork(new URL('./trial.mjs', import.meta.url), [], {
    execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const results = [];
  child.on('message', result => results.push(result));
  const closed = once(child, 'close');
  child.send({ profile, steps });
  const [code, signal] = await closed;
  if (code !== 0 || results.length !== 1) throw new Error('Trial did not finish: ' + (signal ?? code));
  return results[0];
}

/** Revalidate prerequisites after every deletion. No candidate inherits
 * a workspace, editor buffer, loader cache or issued page from another. */
export async function runHistory({ profile, steps }, options = {}, execute = trial) {
  async function replay(actions) {
    if (!validHistory(profile, actions)) return { status: 'invalid' };
    try {
      const result = await execute(profile, actions);
      if (!['pass', 'fail', 'invalid', 'unavailable'].includes(result?.status)
        || (result.status === 'fail' && !(typeof result.signature === 'string' && result.signature.trim()))) {
        throw new Error('Malformed observation from ' + profile);
      }
      return result;
    } catch (error) {
      return { status: 'unavailable', evidence: { error: String(error) } };
    }
  }
  const initial = await replay(steps);
  if (initial.status !== 'fail' || options.reduce === false) return { initial };
  const reduction = await reduceHistory(steps, replay, { ...options, expectedSignature: initial.signature });
  return { initial, reduction };
}
