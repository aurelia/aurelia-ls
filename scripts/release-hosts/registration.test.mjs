import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { text } from './lsp.mjs';
import { cases, registrationFixture } from './registration-fixture.mjs';

for (const app of ['alpha', 'beta']) {
  test('registration controls change the intended input only: ' + app, t => {
    const { roots, active, set, digests, view, peer, child, owner } = registrationFixture('6.0.3', app);
    t.after(() => rmSync(roots.root, { recursive: true, force: true }));
    assert.equal(active, roots[app + 'Root']);
    const files = new Map(), changed = [];
    let prior;
    for (const row of cases) {
      const wasChanged = set(row);
      assert.equal(wasChanged, prior != null && text(view) !== prior);
      prior = text(view);
      assert.equal(files.has(row.id), false);
      files.set(row.id, digests());
      if (wasChanged) changed.push(row.id);
      if (row.id === 'namespace') {
        assert.match(text(owner), /dependencies: \[VoyageCard, kit\]/);
        assert.doesNotMatch(text(view), /<import/);
        assert.doesNotMatch(text(path.join(active, 'src/main.ts')), /ReleaseCard|card-kit/);
      }
      assert.match(text(view), /<release-card>/);
      for (const other of [peer, child]) {
        assert.match(text(other), /<release-card>/);
        assert.doesNotMatch(text(other), /card-kit/);
      }
    }
    assert.deepEqual(changed, ['markup', 'convention', 'as-static', 'as-metadata', 'restored']);
    const delta = (a, b) => Object.keys(files.get(a)).filter(key => files.get(a)[key] !== files.get(b)[key]);
    assert.deepEqual(delta('before-redirect', 'redirect'), ['vendor/card-kit/package.json']);
    assert.deepEqual(delta('namespace', 'rename-resource'), ['vendor/card-kit/src/index.js']);
    assert.deepEqual(delta('namespace', 'module-registry'), ['vendor/card-kit/src/index.js']);
    assert.deepEqual(delta('namespace-first', 'alias-first'), ['apps/' + app + '/src/app.ts']);
    for (const restored of ['restore', 'restore-source', 'restored']) {
      assert.deepEqual(files.get(restored), files.get('namespace'));
    }
  });
}
