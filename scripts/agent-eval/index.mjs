import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { materialize } from './apps.mjs';
import { emptyDirectory, prepare, read } from './kit.mjs';
import { getTask, tasks } from './tasks.mjs';

const { values, positionals: [command, id, destination, answer] } = parseArgs({
  allowPositionals: true, options: {
    kit: { type: 'string' }, variant: { type: 'string', default: 'main' },
    preview: { type: 'string' }, offline: { type: 'boolean' }, decisions: { type: 'string' },
  },
});

function publicTask(name) {
  const { prompt, kind, variant } = getTask(name, values.variant);
  return { task: name, id: name, variant, kind, prompt };
}

function outside(dir, parent) {
  const relative = path.relative(parent, dir);
  assert.ok(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
    'Use a separate temporary directory');
}

async function main() {
  if (command === 'list') return Object.keys(tasks).map(publicTask);
  if (command === 'prepare') return prepare(id, values);
  const task = getTask(id, values.variant);
  const kit = realpathSync(values.kit ?? process.env.AURELIA_EVAL_KIT ?? '');
  const manifest = read(path.join(kit, 'kit.json'));
  const root = command === 'stage' ? emptyDirectory(destination) : realpathSync(destination);
  outside(root, path.resolve(import.meta.dirname, '../..'));
  outside(root, kit);
  outside(kit, root);
  if (command === 'stage') {
    const { roots, files, sourceDigest } = materialize(task);
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), contents, { flag: 'wx' });
    }
    for (const [prefix, cohort] of Object.entries(roots)) {
      assert.ok(cohort === 'rc1' || cohort === 'rc2');
      cpSync(path.join(kit, cohort, 'node_modules'), path.join(root, prefix, 'node_modules'),
        { recursive: true, verbatimSymlinks: true });
    }
    return { ...publicTask(id), root, sourceDigest, packages: Object.values(roots).map(key => manifest[key].version) };
  }
  if (command === 'score') {
    const { score } = await import('./score.mjs');
    outside(realpathSync(answer), root);
    const text = readFileSync(answer, 'utf8').replace(/^\uFEFF/, '');
    if (values.decisions) outside(realpathSync(values.decisions), root);
    return score(task, root, kit, text, values.decisions ? read(values.decisions) : {});
  }
  throw new Error('Use list, prepare, stage or score');
}

console.log(JSON.stringify(await main()));
