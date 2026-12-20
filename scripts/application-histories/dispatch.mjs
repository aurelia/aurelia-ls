import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stageDispatch } from '../release-versions-dispatch.mjs';

// Two routes to the same checkout. A tool may keep history of its own
// (open documents, diagnostic baselines), but the saved app is identical.
export const dispatchPaths = {
  attachFirst: ['night', 'rename', 'preserve', 'rekey', 'repair'],
  editFirst: ['rekey', 'preserve', 'rename', 'repair', 'night'],
  restore: ['undoRekey', 'follow', 'undoRepair', 'undoRename', 'day'],
};

const read = file => readFileSync(file, 'utf8');

/** Stage beneath a disposable parent that supplies the test's own Aurelia
 * packages. No install or file watcher notifications are implied. */
export function stageDispatchHistory(parent) {
  const app = stageDispatch(parent);
  const { root, main, entry } = app;
  app.start('linked');
  app.save('itinerary');
  const day = path.dirname(entry);
  const relief = path.join(root, 'vendor/night');
  const night = path.join(relief, 'index.js');
  const view = path.join(relief, 'shift.html');
  const link = path.join(root, 'node_modules/@dispatch/shift');
  const config = path.join(root, 'vite.config.ts');
  const manifest = path.join(relief, 'package.json');
  mkdirSync(relief);
  const shift = JSON.parse(read(path.join(day, 'package.json')));
  const counter = "import { batch } from '@aurelia/runtime';\n" + read(entry)
    .replace('  expanded = true;', [
      "  driver = 'Alex';",
      "  gift = 'Sam';",
      "  recipientName = 'Jo';",
      '  expanded = true;',
      '  reconcile() {',
      '    batch(() => {',
      "      this.trips.unshift({ destination: 'West' });",
      '      batch(() => { this.expanded = true; });',
      '      this.trips.shift();',
      '    });',
      '  }',
    ].join('\n'));
  const template = read(path.join(day, 'shift.html')) + [
    '<button id="sync" click.trigger="reconcile()">Resync</button>',
    '<header>Next: ${trips[0].destination}</header>',
    '<output id="driver">${driver}</output>',
    '<let recipient_name.bind="gift"></let>',
    '<p id="recipient">${recipientName}</p>',
    '',
  ].join('\n');
  const spare = counter.replace("'North'", "'Coast'").replace("'Alex'", "'Noah'");
  const policy = value => `export default { resolve: { preserveSymlinks: ${value} } };\n`;
  const named = name => JSON.stringify({ ...shift, name }, null, 2) + '\n';
  writeFileSync(entry, counter);
  writeFileSync(path.join(day, 'shift.html'), template);

  const edits = new Map([
    ['rename', [night, spare.replace('driver =', 'leader =')]],
    ['undoRename', [night, spare]],
    ['repair', [view, template.replace('${driver}', '${leader}')]],
    ['undoRepair', [view, template]],
    ['preserve', [config, policy(true)]],
    ['follow', [config, policy(false)]],
    ['rekey', [manifest, named('@dispatch/relief')]],
    ['undoRekey', [manifest, named('@dispatch/night')]],
  ]);
  for (const id of ['undoRename', 'undoRepair', 'follow', 'undoRekey']) {
    const [file, text] = edits.get(id);
    writeFileSync(file, text, { flag: 'wx' });
  }

  function apply(id) {
    const edit = edits.get(id);
    if (edit) {
      const [file, after] = edit;
      const before = read(file);
      if (before === after) return;
      assert.ok([...edits.values()].some(([target, text]) => target === file && text === before),
        'Unexpected change to ' + file);
      writeFileSync(file, after);
      return;
    }
    assert.ok(['day', 'night', 'detach'].includes(id), 'Unknown dispatch step: ' + id);
    const target = id === 'day' ? day : id === 'night' ? relief : null;
    const existing = lstatSync(link, { throwIfNoEntry: false });
    if (existing) {
      assert.ok(existing.isSymbolicLink(), 'Expected staged package link');
      const current = realpathSync(link);
      if (current === target) return;
      assert.ok(current === day || current === relief, 'Unexpected package link');
      unlinkSync(link);
    }
    if (target) symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  }
  return { root, main, entry, night, link, config, apply, dispose: app.dispose };
}
