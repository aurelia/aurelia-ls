import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assignmentHistory } from './assignments.mjs';
import { stageAssignments } from './stage-assignments.mjs';

const read = file => readFileSync(new URL('../../fixtures/projects-and-milestones/' + file, import.meta.url), 'utf8');

test('relocation keeps the same models, views and framework dependencies', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'assignment history-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'Team 🚲');
  mkdirSync(root);
  stageAssignments(root);
  assert.deepEqual(readdirSync(parent), ['Team 🚲']);
  const staged = file => readFileSync(path.join(root, file), 'utf8');
  assert.deepEqual(assignmentHistory(staged), assignmentHistory(read));
  assert.match(staged('vite.config.ts'), /@aurelia\/vite-plugin/);
  const paths = JSON.parse(staged('tsconfig.json')).compilerOptions.paths;
  for (const [name, targets] of Object.entries(JSON.parse(read('tsconfig.json')).compilerOptions.paths)) {
    assert.deepEqual(paths[name].map(file => realpathSync(file)),
      targets.map(target => realpathSync(new URL('../../fixtures/projects-and-milestones/' + target, import.meta.url))));
  }
  assert.throws(() => stageAssignments(root), /empty assignment workspace/);
});

test('only the assignment input moves; the persisted title, review form and closed peer have separate lives', () => {
  const steps = assignmentHistory(read);
  const form = 'src/routes/task-item-list-route.html';
  const detail = 'src/routes/task-item-detail-route.html';
  const owner = 'src/routes/task-item-list-route.ts';
  const state = 'src/task-item-browse-state.ts';
  assert.deepEqual(steps.map(step => step.id),
    ['initial', 'draft', 'owner', 'repair', 'saved', 'dependency', 'list', 'complete', 'restore']);
  const changes = steps.slice(1).map(({ saved }, i) => Object.keys(saved)
    .filter(file => steps[i].saved[file] !== saved[file]).sort());
  assert.deepEqual(changes, [[], [owner], [], [form], [state], [form], [detail], [form, owner, state, detail].sort()]);
  assert.equal(steps[1].drafts[form], steps[2].drafts[form]);
  assert.match(steps[3].drafts[form], /topic".*📎 \$\{previewMissing\}/);
  for (const { saved } of steps) {
    assert.match(saved[form], /\$\{taskItem\.title\}/);
    assert.doesNotMatch(saved[form], /previewMissing/);
    assert.equal(saved[owner].length, read(owner).length);
    assert.equal(saved[state].length, read(state).length);
  }
  assert.match(steps[6].saved[form], /state\.projectTitleForTaskItem/);
  assert.match(steps[6].saved[detail], /state\.projectLabelForTaskItem/);
  assert.match(steps[7].saved[detail], /state\.projectTitleForTaskItem/);
  for (const [file, text] of Object.entries(steps.at(-1).saved)) assert.equal(text, read(file));
});

test('a missing or ambiguous anchor cannot silently turn a transition into a no-op', () => {
  for (const change of [text => text.replace('this.title,', 'this.name,'), text => text + 'this.title,']) {
    assert.throws(() => assignmentHistory(file => file.endsWith('list-route.ts') ? change(read(file)) : read(file)),
      /Expected one this.title/);
  }
});
