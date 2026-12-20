import assert from 'node:assert/strict';

const form = 'src/routes/task-item-list-route.html';
const owner = 'src/routes/task-item-list-route.ts';
const detail = 'src/routes/task-item-detail-route.html';
const state = 'src/task-item-browse-state.ts';

function once(text, before, after) {
  assert.equal(text.split(before).length, 2, `Expected one ${before} in Projects and Milestones`);
  return text.replace(before, () => after);
}

/**
 * Inputs only. Start from a pristine copy of fixtures/projects-and-milestones.
 * Keep the same process, write only changed saved files and never flush a draft
 * to disk. An editor overlays drafts; a build or disk-only reader does not.
 *
 * @param {(relativePath: string) => string} read
 * @returns {ReadonlyArray<{id: string, saved: Readonly<Record<string, string>>, drafts: Readonly<Record<string, string>>}>}
 */
export function assignmentHistory(read) {
  const original = Object.fromEntries([form, owner, detail, state].map(file => [file, read(file)]));
  const binding = 'value.bind="title"';
  const edit = html => once(html, binding, 'value.bind="topic"');
  const field = 'id="title-field">';
  const draft = once(original[form], field, field + '<small>📎 ${previewMissing}</small>');
  const renamed = {
    ...original,
    [owner]: once(once(original[owner], 'title: string', 'topic: string'), 'this.title,', 'this.topic,'),
  };
  const saved = { ...renamed, [form]: edit(original[form]) };
  const move = text => once(text, 'projectLabelForTaskItem(', 'projectTitleForTaskItem(');
  const dependency = { ...saved, [state]: move(saved[state]) };
  const list = { ...dependency, [form]: move(saved[form]) };
  const complete = { ...list, [detail]: move(saved[detail]) };
  const step = (id, files, overlay = {}) => Object.freeze({
    id, saved: Object.freeze(files), drafts: Object.freeze(overlay),
  });
  return Object.freeze([
    step('initial', original),
    step('draft', original, { [form]: draft }),
    step('owner', renamed, { [form]: draft }),
    step('repair', renamed, { [form]: edit(draft) }),
    step('saved', saved),
    step('dependency', dependency),
    step('list', list),
    step('complete', complete),
    step('restore', original),
  ]);
}
