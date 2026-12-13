import assert from 'node:assert/strict';
import path from 'node:path';
import { materialize } from './apps.mjs';
import { compiler } from './compiler.mjs';
import { feature } from './feature.mjs';
import { hash, read } from './kit.mjs';
import { negative } from './negative.mjs';
import { rename } from './rename.mjs';
import { silent, shared, imperative, stale } from './routes.mjs';

const frozen = read(path.resolve(import.meta.dirname, '../../fixtures/agent-eval/frozen.json'));
export const tasks = { rename, negative, feature, compiler, silent, shared, imperative, stale };

export function getTask(id, variant) {
  if (!Object.hasOwn(tasks, id) || !['main', 'holdout'].includes(variant)) throw new Error('Unknown task or variant');
  const task = { ...tasks[id](variant), id, variant };
  const actual = { source: materialize(task).sourceDigest, prompt: hash(task.prompt) };
  assert.deepEqual(actual, frozen[id][variant], 'Study input changed: ' + id + '/' + variant);
  return task;
}
