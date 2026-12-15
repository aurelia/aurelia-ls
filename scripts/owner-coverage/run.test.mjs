// Real provider calibration, opt-in and built-input only (not part of root Vitest).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyCoverage } from './run.mjs';

test('a real worker receipt identifies a source-loaded owner and fails closed on artifact drift', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'owner evidence '));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const out = path.join(parent, 'fresh');
  const owner = 'packages/semantic-runtime/src/kernel/store.ts';
  const file = 'packages/semantic-runtime/test/kernel-publication.test.ts';
  const result = spawnSync(process.execPath, [
    path.join(import.meta.dirname, 'run.mjs'), '--owner', owner, '--test', file,
    '--name', 'publishes a changed evidence value', '--hit', 'replacePublication',
    '--miss', 'replaceOwnedPublication', '--out', out,
  ], { encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const observed = verifyCoverage(out);
  assert.deepEqual(observed, JSON.parse(result.stdout));
  assert.equal(observed.worker.script, owner);
  assert.equal(observed.cases.passed.length, 1);
  assert(observed.worker.witnesses[0].count > 0);
  assert.equal(observed.worker.witnesses[1].count, 0);

  const extra = path.join(out, 'report', 'old.json');
  writeFileSync(extra, '{}');
  assert.throws(() => verifyCoverage(out), /extra Vitest reports/);
  rmSync(extra);
  const worker = path.join(out, 'worker.json');
  const original = readFileSync(worker);
  rmSync(worker);
  assert.throws(() => verifyCoverage(out), /Missing or extra coverage artifacts/);
  writeFileSync(worker, Buffer.concat([original, Buffer.from('\n')]));
  assert.throws(() => verifyCoverage(out), /receipt mismatch/);
  writeFileSync(worker, original);
  assert.deepEqual(verifyCoverage(out), observed);
});
