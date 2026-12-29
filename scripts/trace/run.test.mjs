import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkReport, readReport } from './report.mjs';

// A syntactically valid transform can still miss the executing branch.
// Exercise an installed set of workspace dependencies and both bundles.
test('a real edit accounts for the replacement, surviving syntax, checker and exact restored answers', () => {
  const parent = realpathSync.native(tmpdir());
  assert.notEqual(path.parse(parent).root, parent);
  const dir = mkdtempSync(path.join(parent, 'ls-history-'));
  const evidence = path.join(dir, 'result');
  const env = { ...process.env, TMP: dir, TEMP: dir, TMPDIR: dir };
  // Do not leak the node:test control channel to the server launcher.
  delete env.NODE_TEST_CONTEXT;
  const launch = (file, args) => execFileSync(process.execPath, [path.join(import.meta.dirname, file), ...args],
    { encoding: 'utf8', env, windowsHide: true });
  try {
    launch('run.mjs', ['--scenario', 'edit', '--out', evidence]);
    assert.match(launch('check.mjs', [evidence]), /Reconciled/);
    const data = readReport(evidence);
    checkReport(data);
    const { join, rows } = data.report;
    assert.equal(join.length, 13);
    const hover = rows.find(row => row.slot === join.find(r => r.step === 'price').slot);
    assert.deepEqual(hover.decisions.map(d => d.reason).filter(r => r.startsWith('hover.')),
      ['hover.prepared', 'hover.validated']);
    const menu = rows.find(row => row.slot === join.find(r => r.step === 'complete').slot);
    assert.deepEqual(menu.decisions.map(d => d.reason).filter(r => r.startsWith('completion.')),
      ['completion.prepared', 'completion.validated']);
    const sibling = rows.find(row => row.slot === join.find(r => r.step === 'sibling').slot);
    assert(!sibling.decisions.some(d => d.reason === 'hover.validated'));
    const typo = rows.find(row => row.slot === join.find(r => r.step === 'typo').slot);
    const decisions = new Set(typo.decisions.map(d => d.reason));
    for (const reason of ['rebase.revoked.html', 'evaluation.miss.baseline', 'syntax.reused',
      'syntax.parsed', 'compiler.base.reused', 'compiler.overlay.no-entry']) {
      assert(decisions.has(reason), reason);
    }
    assert(typo.cost.fsConsumers.some(row => row.kind !== 'gap' && row.calls > 0));
    const file = path.join(evidence, 'trace.json');
    const changed = JSON.parse(readFileSync(file, 'utf8'));
    changed.results[0].digest = 'wrong answer';
    writeFileSync(file, JSON.stringify(changed));
    assert.throws(() => readReport(evidence), /changed delivered answers/);
  } finally {
    assert.equal(path.dirname(realpathSync.native(dir)), parent);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
