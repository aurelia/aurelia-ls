import assert from 'node:assert/strict';
import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function outside(folder, parent) {
  const relative = path.relative(parent, folder);
  assert(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
    'Keep trial, kit, records and checkout separate');
}

// The absolute -C argument is evidence of what the client saw. Never edit it
// or follow a compatibility junction at that old location during a replay.
export function trialWorkspace(input) {
  const { root, definition } = input;
  assert.equal(root, definition.root, 'Different recorded trial roots');
  assert(path.isAbsolute(root) && path.resolve(root) === root, 'Expected a canonical recorded trial path');
  const id = path.basename(root);
  assert.match(id, /^work-[a-zA-Z0-9]{6}$/u, 'Not a generated participant root');
  if (Object.hasOwn(input, 'workspaceId')) assert.equal(input.workspaceId, id, 'Trial identifier changed');

  const folder = path.join(realpathSync(tmpdir()), id);
  assert(lstatSync(folder).isDirectory(), 'Expected a physical trial directory');
  assert.equal(realpathSync(folder), folder, 'Linked trial directory');
  return folder;
}
