import assert from 'node:assert/strict';
import path from 'node:path';
import { materialize } from './apps.mjs';
import { compiler } from './compiler.mjs';
import { feature } from './feature.mjs';
import { hash, read } from './kit.mjs';
import { negative } from './negative.mjs';
import { rename } from './rename.mjs';
import { silent, shared, imperative, stale } from './routes.mjs';
import { panels } from './second/panels.mjs';
import { journeys } from './second/journeys.mjs';
import { ledger } from './second/ledger.mjs';

const frozen = read(path.resolve(import.meta.dirname, '../../fixtures/agent-eval/frozen.json'));
export const tasks = { rename, negative, feature, compiler, silent, shared, imperative, stale };
// Keep the first study's list and automatic check population unchanged.
const second = { panels, journeys, ledger };
const screen = read(path.resolve(import.meta.dirname, '../../fixtures/agent-eval/second.json'));

export function getTask(id, variant) {
  const study = Object.hasOwn(second, id) ? second : tasks;
  if (!Object.hasOwn(study, id) || !['main', 'holdout'].includes(variant)) throw new Error('Unknown task or variant');
  const task = { ...study[id](variant), id, variant };
  const actual = { source: materialize(task).sourceDigest, prompt: hash(task.prompt) };
  const expected = study === second ? { source: screen.sources[id][variant], prompt: screen.prompts[id][variant] } : frozen[id][variant];
  assert.deepEqual(actual, expected, 'Study input changed: ' + id + '/' + variant);
  return task;
}
