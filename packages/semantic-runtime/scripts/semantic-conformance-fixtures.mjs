import path from 'node:path';

/**
 * Keep the selected order, including interleaved visits to a fixture. Once
 * its last assertion has run, neither the runtime nor its answers need to
 * keep that project's compiler and analysis graph alive for the next one.
 */
export async function runConformanceAssertions(assertions, packageRoot, createRuntime, runAssertion) {
  const roots = assertions.map(assertion => assertion.assertionKind === 'query-catalog-expectations'
    ? null
    : path.resolve(path.join(packageRoot, assertion.fixture)));
  const lastUse = new Map(roots.map((root, index) => [root, index]));
  const active = new Map();
  const results = [];

  function release(root) {
    const fixture = active.get(root);
    if (!fixture) return;
    active.delete(root);
    fixture.answers.clear();
    fixture.runtime.retireWorkspaceIncarnation();
  }

  try {
    for (const [index, assertion] of assertions.entries()) {
      const root = roots[index];
      // Creation stays inside the assertion's error handling. A failed
      // creation must not poison the next assertion with a rejected promise.
      async function openFixture() {
        if (root == null) throw new Error('A catalog assertion has no fixture.');
        let fixture = active.get(root);
        if (!fixture) {
          const runtime = await createRuntime({
            workspaceRoot: root,
            storeKey: `semantic-conformance:${path.basename(root)}`,
          });
          fixture = { runtime, answers: new Map() };
          active.set(root, fixture);
        }
        return fixture;
      }

      results.push(await runAssertion(assertion, openFixture));
      if (lastUse.get(root) === index) release(root);
    }
    return results;
  } finally {
    for (const root of active.keys()) release(root);
  }
}
