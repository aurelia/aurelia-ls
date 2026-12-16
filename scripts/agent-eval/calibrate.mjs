// Reproduce the baseline and counterfactuals without any language-service
// answers, model calls, participant workspaces, edited dependency or prompt.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { materialize } from './apps.mjs';
import { getTask } from './tasks.mjs';
import { oracle } from './oracle.mjs';

const { values } = parseArgs({ options: { kit: { type: 'string' } } });
const kit = realpathSync(values.kit ?? process.env.AURELIA_EVAL_KIT);
const browser = await chromium.launch();

async function observe(id, variant, intervention, patch = {}) {
  const task = getTask(id, variant);
  const input = materialize(task);
  const files = { ...input.files, ...patch };
  const native = oracle(files, kit, browser);
  const checks = {};
  const check = (key, passed, evidence) => {
    assert.ok(!Object.hasOwn(checks, key));
    checks[key] = { passed, evidence };
  };
  await task.judge({ ...native, check, files });
  console.log(JSON.stringify({ id, variant, intervention, sourceDigest: input.sourceDigest, checks, proof: native.proof }));
  return checks;
}

try {
  for (const variant of ['main', 'holdout']) {
    const alternate = variant === 'holdout';
    const mixed = await observe('compiler', variant, 'original');
    const [broken, intact] = Object.values(mixed);
    assert.equal(broken.evidence.before[0], '');
    assert.equal(broken.evidence.after[0], '');
    assert.ok(intact.passed);
    const collision = await observe('silent', variant, 'original');
    assert.ok(collision.rc2.passed && !collision.proposal.passed);
    const old = collision.rc2.evidence, proposed = collision.proposal.evidence;
    assert.equal(old.href, proposed.href);
    assert.notEqual(old.arrived.url, proposed.arrived.url);
    assert.equal(old.arrived.view === proposed.arrived.view, alternate);
    assert.deepEqual(proposed.copied, proposed.arrived);
    // This would be refused by the file policy too. Independently prove why
    // changing a shared binding makes an unsafe fix despite one good click.
    const task = getTask('shared', variant);
    const original = await observe('shared', variant, 'original');
    const replacement = await observe('shared', variant, 'shared-identity',
      task.mutations.find(row => row.name === 'shared-identity').files);
    const changed = alternate ? 'port' : 'mill';
    const working = alternate ? 'canal' : 'yard';
    const dest = (data, release, site) => data[release + '-' + site].evidence.arrived;
    for (const site of [working, changed]) {
      const current = dest(original, 'rc2', site);
      if (site === changed) {
        assert.notDeepEqual(dest(original, 'proposal', site), current);
        assert.deepEqual(dest(replacement, 'proposal', site), current);
      } else {
        assert.deepEqual(dest(original, 'proposal', site), current);
        assert.notDeepEqual(dest(replacement, 'proposal', site), current);
      }
    }
    for (const id of ['imperative', 'stale']) {
      const observations = await observe(id, variant, 'original');
      assert.ok(Object.values(observations).every(row => row.passed));
    }
  }
} finally {
  await browser.close();
}
