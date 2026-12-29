// Read back the evidence the same way after a run and during offline review.
// Never borrow a profile clock from a different replay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { account, decodeRecording, joinStdio } from './account.mjs';
import { occurrences } from './occurrences.mjs';
import { joinEditor } from './editor-join.mjs';
import { sampleSummary } from './profile.mjs';

export const schema = 'aurelia-ls/lab/1';

export function readReport(directory) {
  const read = name => JSON.parse(readFileSync(path.join(directory, name + '.json'), 'utf8'));
  const build = read('build');
  assert.equal(build.schema, schema);
  const trace = read('recording');
  const vectors = decodeRecording(trace);
  const ledger = account(trace, vectors);
  const calls = occurrences(trace, vectors);
  if (build.editor) {
    const baseline = read('baseline'), client = read('client');
    assert.deepEqual(client.gestures.map(g => g.name), baseline.gestures.map(g => g.name));
    const join = joinEditor({ ...client, requests: trace.requests, timebase: trace.timebase, drift: trace.drift });
    return { build, baseline, client, report: { ...ledger, join }, profiles: [], calls };
  }
  const baseline = read('plain');
  const host = mode => {
    const run = read(mode);
    assert.equal(run.mode, mode);
    assert.equal(run.scenario, build.scenario);
    assert.deepEqual(run.results, baseline.results, mode + ' changed delivered answers');
    assert.deepEqual(run.requests.slice(1).map(r => r.step), run.results.map(r => r.step));
    assert.deepEqual(run.requests.map(r => [r.step, r.method]), baseline.requests.map(r => [r.step, r.method]));
    return run;
  };
  host('plain');
  const client = host('trace');
  const join = joinStdio(client.requests, trace, ledger);
  const profiles = build.profiles.map(mode => {
    assert(['cpu', 'allocation'].includes(mode));
    const run = host(mode), samples = read(mode + '-samples');
    assert.equal(samples.mode, mode);
    assert.equal(samples.mapHash, build.hashes.controlMap);
    return sampleSummary(samples, run.requests);
  });
  return { build, baseline, client, report: { ...ledger, join }, profiles, calls };
}

export function checkReport({ build, report }) {
  // A desktop snapshot can have other requests pending. Only grade the
  // gestures we offered; a missing delivery or ambiguous join isn't success.
  if (build.editor) {
    assert.equal(report.join.clock.status, 'bounded');
    assert(report.join.gestures.length > 0);
    for (const gesture of report.join.gestures) {
      assert(gesture.delivered, gesture.name + ': ' + gesture.status);
    }
  } else {
    assert(report.complete, 'Partial accounting; inspect pending or ambiguous intervals in report.json');
  }
}
