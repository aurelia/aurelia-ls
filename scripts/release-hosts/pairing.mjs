import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { legacyMcp } from './install.mjs';

export const baselines = {
  published: {
    archive: '48899b276004685d5e1ebb81f2c2b1738de193d782712a077abf5f655be9ef72',
    tarball: 'ae802ac25107e88f9ce3a9cb65b16d4d8bde9f50a9d939ebddbb77ea569da7ef',
  },
  historical: {
    archive: '4786c39f65ec0f152f511d87f8f40c5510cefb06d1498f8c88ff89d59c8da7c2',
    tarball: legacyMcp,
  },
};

// Never let a scripted save or restoration hide a host write to the same file.
// On failure keep unexpected bytes in the disposable workspace for inspection.
export function writeTransition(file, expected, next) {
  assert.equal(readFileSync(file, 'utf8'), expected, 'Unexpected modification before writing ' + file);
  writeFileSync(file, next);
}

// Archive and installed executable identities matter even if both products
// have the same version, menus or diagnostic counts as their predecessors.
export function verifyPairs({ baseline, comparison, roots, release, candidate, editorOnly, mcpOnly, rollback }, mixed) {
  const pin = baselines[baseline];
  assert.equal(release.editor.archive, pin.archive);
  assert.equal(release.tool.archive, pin.tarball);
  assert.notEqual(candidate.editor.archive, pin.archive);
  assert.notEqual(candidate.tool.archive, pin.tarball);
  assert.notEqual(candidate.editor.sha256, release.editor.sha256);
  assert.notDeepEqual(candidate.tool.runtime, release.tool.runtime);
  for (const app of [candidate.alpha, candidate.beta]) {
    assert.equal(app.selection.target, comparison.profile);
    assert.equal(app.resume.compareTo, comparison.profile);
    assert.equal(app.targetRevision, comparison.revision);
  }
  assert.equal(candidate.proposal.replay.target, comparison.profile);
  assert.equal(candidate.proposal.taskSite.arguments.compareTo, comparison.profile);

  if (baseline === 'historical') {
    assert.deepEqual(candidate.menus.expert, release.menus.published, 'The legacy tool names changed');
    // Only 0.5.5 / 0.3.4 miss the HTML-only import. Never require that
    // deficiency from later releases to tell the two hosts apart.
    if (roots.templateImport) {
      assert.notDeepEqual(release.linkedCard.definition, candidate.linkedCard.definition, 'No editor contrast');
      assert.notDeepEqual(release.linkedCard.alpha, candidate.linkedCard.alpha, 'No MCP contrast');
    }
  } else {
    assert.deepEqual(candidate.menus, release.menus);
    assert.equal(release.binding.implicit.editor.edits.length, 3);
    assert.equal(candidate.binding.implicit.editor.reason, 'source-not-editable');
    for (const pair of [release, candidate]) {
      const { implicit, explicit } = pair.binding;
      assert.deepEqual(implicit.mcp, implicit.editor);
      assert.deepEqual(explicit.mcp, explicit.editor);
      assert.equal(explicit.editor.edits.length, 3);
    }
    assert.deepEqual(candidate.binding.explicit, release.binding.explicit);
  }

  const check = (pair, editor, mcp) => {
    assert.equal(pair.reconnected, true);
    assert.equal(pair.tool.archive, pair.artifact.sha256);
    for (const key of ['ownership', 'rename', 'cycle']) assert.deepEqual(pair[key], release[key], key);
    assert.deepEqual(pair.editor, editor.editor);
    assert.deepEqual(pair.tool, mcp.tool);
    assert.deepEqual(pair.menus, mcp.menus);
    const { definition, hover } = editor.linkedCard;
    const { alpha, beta } = mcp.linkedCard;
    assert.deepEqual(pair.linkedCard, { definition, hover, alpha, beta });
    if (baseline === 'published') {
      for (const phase of ['implicit', 'explicit']) {
        assert.deepEqual(pair.binding[phase], { editor: editor.binding[phase].editor, mcp: mcp.binding[phase].mcp });
      }
      assert.deepEqual(pair.binding.restored, pair.binding.implicit);
      assert.deepEqual(pair.binding.reconnected, pair.binding.implicit);
      assert.equal(pair.binding.held, 'stale');
    }
  };
  check(release, release, release);
  check(candidate, candidate, candidate);
  if (!mixed) return;
  check(editorOnly, candidate, release);
  check(mcpOnly, release, candidate);
  check(rollback, release, release);
}
