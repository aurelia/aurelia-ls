// One process per replay. Constructing another createRequire in the same
// process can still give us the provider selected before a junction moved.
import { validHistory } from './generate.mjs';

const observers = {
  semantic: () => import('./semantic.mjs'),
  migration: () => import('./migration.mjs'),
  editor: () => import('./editor.mjs'),
  browser: () => import('./browser.mjs'),
  topology: () => import('./topology.mjs'),
};

process.once('message', async ({ profile, steps }) => {
  try {
    if (!validHistory(profile, steps)) throw new Error('Invalid trial input');
    const { replay } = await observers[profile]();
    const outcome = await replay(steps);
    process.send(outcome);
  } catch (error) {
    process.send({ status: 'unavailable', evidence: { error: String(error) } });
  }
});
