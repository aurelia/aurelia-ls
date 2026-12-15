import assert from 'node:assert/strict';
import { basename } from 'node:path';
import test from 'node:test';

import { runBrowserBatch } from '../out/browser.js';
import { ProductionBuildBatch } from '../out/build.js';
import { assuranceScenarios } from '../out/contract.js';
import { assertScenarioBrowserEvidence, assertScenarioBuildEvidence, runAssurance } from '../out/run.js';

test('unknown scenarios never fall through to a different journey or skip its evidence', async t => {
  const unexpected = () => assert.fail('an unknown scenario reached a build, browser or transcript');
  t.mock.method(ProductionBuildBatch, 'create', unexpected);
  const batch = { get jit() { unexpected(); } };
  const launch = { get executablePath() { unexpected(); } };
  for (const scenario of ['hello-wold', 'constructor', '__proto__', ['g0'], 'all']) {
    const invalid = /Unknown assurance scenario/u;
    assert.throws(() => assertScenarioBuildEvidence(scenario, {}), invalid);
    assert.throws(() => assertScenarioBrowserEvidence(scenario, batch), invalid);
    await assert.rejects(runBrowserBatch('', '', scenario, launch), invalid);
    await assert.rejects(runAssurance({ adapterSpecifier: '', scenario, fixtureRoot: 'custom' }), invalid);
  }
});

test('scenario selection preserves the G0 probe, compatibility boundary and fixture overrides', async t => {
  const stop = new Error('captured build request');
  let request;
  t.mock.method(ProductionBuildBatch, 'create', async options => {
    request = options;
    throw stop;
  });
  async function capture(options) {
    await assert.rejects(runAssurance({ adapterSpecifier: '', ...options }), error => error === stop);
    return request;
  }
  assert.equal(basename((await capture({})).fixtureRoot), 'g0');
  for (const scenario of assuranceScenarios) {
    const build = await capture({ scenario });
    assert.equal(build.runtimeParserProbe, scenario === 'g0', scenario);
    const compatible = scenario === 'compatible-hooks' || scenario === 'compiler-hooks';
    assert.equal(build.compilationMode, compatible ? 'compatible' : 'strict', scenario);
  }
  assert.equal(basename((await capture({ scenario: 'localized-form' })).fixtureRoot),
    'app-pattern-localized-state-backed-form');
  assert.equal((await capture({ scenario: 'hello-world', fixtureRoot: 'custom' })).fixtureRoot, 'custom');
});

test('compiler hook scenarios share a journey but not the build expectation', () => {
  const names = ['compiler-hooks-app', 'css-child', 'opaque-literal', 'opaque-policy',
    'styled-panel', 'transparent-gate', 'undecided-gate'];
  const compiled = {
    compilation: { mode: 'strict', fallbackScope: 'none', preserved: [] },
    artifacts: names.map(definitionName => ({ definitionName })),
  };
  const fallback = {
    compilation: { mode: 'compatible', fallbackScope: 'application', preserved: names.map(resourceName => ({ resourceName })) },
    artifacts: [],
  };
  assertScenarioBuildEvidence('compiler-hooks', fallback);
  assertScenarioBuildEvidence('strict-compiler-hooks', compiled);
  assert.throws(() => assertScenarioBuildEvidence('compiler-hooks', compiled), assert.AssertionError);
  assert.throws(() => assertScenarioBuildEvidence('strict-compiler-hooks', fallback), assert.AssertionError);
});
