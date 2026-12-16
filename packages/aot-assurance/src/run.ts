import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';

import type { AssuranceReceipt, AssuranceScenario, EmissionFalsifier } from './contract.js';
import { runBrowserBatch, scenarioPlan, type BrowserBatchResult } from './browser.js';
import { ProductionBuildBatch } from './build.js';
import { assertWrittenBuild, fixtureSourceTree } from './delivery.js';
import {
  assertAotBuildEvidence,
  assertProbePolicy,
  assertSemanticParity,
} from './evidence.js';
import { StaticBuildServer } from './server.js';

export interface RunAssuranceOptions {
  readonly adapterSpecifier: string;
  readonly scenario?: AssuranceScenario;
  readonly fixtureRoot?: string;
  readonly receiptPath?: string;
  readonly keepOutput?: boolean;
  readonly falsifier?: EmissionFalsifier;
}

export async function runAssurance(options: RunAssuranceOptions): Promise<AssuranceReceipt> {
  const scenario = options.scenario ?? 'g0';
  const plan = scenarioPlan(scenario);
  const fixtureRoot = options.fixtureRoot ?? resolve(import.meta.dirname, '..', plan.fixture ?? `fixtures/${scenario}`);
  const builds = await ProductionBuildBatch.create({
    adapterSpecifier: options.adapterSpecifier,
    fixtureRoot,
    keepOutput: options.keepOutput === true,
    falsifier: options.falsifier,
    runtimeParserProbe: plan.runtimeParserProbe ?? false,
    compilationMode: plan.compilationMode ?? 'strict',
  });
  const jitServer = new StaticBuildServer(builds.jitOutDir);
  const aotServer = new StaticBuildServer(builds.aotOutDir);
  let browserBatch: BrowserBatchResult | undefined;

  try {
    assertAotBuildEvidence(builds.aotEvidence);
    const jitUrl = await jitServer.start();
    const aotUrl = await aotServer.start();
    const written = { jit: builds.jitReceipt.written, aot: builds.aotReceipt.written };
    browserBatch = await runBrowserBatch(jitUrl, aotUrl, scenario, { written });

    assertScenarioBuildEvidence(scenario, builds.aotEvidence);
    assertScenarioBrowserEvidence(scenario, browserBatch);
    assert.equal(browserBatch.jit.delivery?.build, written.jit.sha256, 'Missing JIT delivery evidence');
    assert.equal(browserBatch.aot.delivery?.build, written.aot.sha256, 'Missing AOT delivery evidence');
    await assertWrittenBuild(builds.jitOutDir, written.jit);
    await assertWrittenBuild(builds.aotOutDir, written.aot);
    assert.equal(await fixtureSourceTree(fixtureRoot), builds.sourceTree, 'Fixture changed during browser verification');

    const receipt = {
      scenario,
      fixture: basename(fixtureRoot),
      sourceTree: builds.sourceTree,
      builds: [builds.jitReceipt, builds.aotReceipt],
      transcripts: [browserBatch.jit, browserBatch.aot],
      aot: builds.aotEvidence,
    } as const;
    if (options.receiptPath !== undefined) {
      const receiptPath = resolve(options.receiptPath);
      await mkdir(dirname(receiptPath), { recursive: true });
      await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    }
    return receipt;
  } finally {
    await browserBatch?.browser.close();
    await Promise.allSettled([jitServer.close(), aotServer.close()]);
    await builds.close();
  }
}

export function assertScenarioBuildEvidence(
  scenario: AssuranceScenario,
  evidence: AssuranceReceipt['aot'],
): void {
  scenarioPlan(scenario).assertBuild?.(evidence);
}

export function assertScenarioBrowserEvidence(
  scenario: AssuranceScenario,
  browserBatch: BrowserBatchResult,
): void {
  const plan = scenarioPlan(scenario);
  const { jit, aot } = browserBatch;
  plan.assertLane(jit);
  plan.assertLane(aot);
  if (plan.runtimeParserProbe) assertProbePolicy(jit, aot);
  assertSemanticParity(jit.semantic, aot.semantic);
}
