import assert from 'node:assert/strict';

// Separate process-local assertions from the cross-run comparison. Never
// compare opaque IDs, package versions or coincident diagnostic counts as
// evidence that an editor and MCP are the intended builds.
export function verifyPairs({ roots, release, candidate, editorOnly, mcpOnly }, mixed) {
  assert.notEqual(release.editor.archive, candidate.editor.archive);
  assert.notEqual(release.tool.archive, candidate.tool.archive);
  assert.deepEqual(candidate.menus.expert, release.menus.published, 'The legacy tool names changed');
  for (const pair of mixed ? [release, candidate, editorOnly, mcpOnly] : [release, candidate]) {
    assert.equal(pair.reconnected, true);
    assert.equal(pair.tool.archive, pair.artifact.sha256);
    for (const key of ['ownership', 'rename', 'cycle']) assert.deepEqual(pair[key], release[key], key);
  }
  if (!mixed) return;

  // The HTML-only import distinguishes the pinned release from the new
  // implementation. The global-registration run is a shared positive.
  if (roots.templateImport) {
    assert.notDeepEqual(release.linkedCard.definition, candidate.linkedCard.definition, 'No editor contrast');
    assert.notDeepEqual(release.linkedCard.alpha, candidate.linkedCard.alpha, 'No MCP contrast');
  }
  for (const [actual, editor, mcp] of [[editorOnly, candidate, release], [mcpOnly, release, candidate]]) {
    assert.deepEqual(actual.editor, editor.editor);
    assert.deepEqual(actual.tool, mcp.tool);
    assert.deepEqual(actual.menus, mcp.menus);
    const { definition, hover } = editor.linkedCard;
    const { alpha, beta } = mcp.linkedCard;
    assert.deepEqual(actual.linkedCard, { definition, hover, alpha, beta });
  }
}
