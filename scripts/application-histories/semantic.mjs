import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { ManagedSemanticWorkspaceSession } from '../../packages/semantic-runtime/out/api/managed-workspace-session.js';
import { assessFrameworkMigration } from '../../packages/semantic-runtime/out/api/migration-assessment.js';
import { advance, canonicalSteps, initialState } from './generate.mjs';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

const request = { projectKey: 'dispatch-counter', inquiryProfile: 'mcp-orientation' };
const rule = 'array-index-resubscribe';
const ownPath = fileURLToPath(import.meta.url);

async function snapshot(runtime, root) {
  const project = { ...request, appRetention: 'retain-app', analysisDepth: 'binding-observation' };
  const owners = ['night', 'shift'].map(dir => runtime.authoredSourceOwnership({
    sourceFilePath: 'vendor/' + dir + '/index.js',
  }).value.owners.map(owner => owner.projectKey));
  const framework = runtime.frameworkReport({ ...request, compareTo: 'freeze-5ca34bb1f0' });
  const sites = assessFrameworkMigration(framework).rows.filter(row => row.rule === rule && row.source)
    .map(row => [path.relative(root, row.source.filePath).replaceAll('\\', '/'), row.source.start, row.source.end, row.status]);
  const summary = await runtime.answerAppQuery({ ...project, kind: 'summary' });
  const diagnostics = await runtime.answerAppQuery({ ...project, kind: 'app-diagnostics', page: { size: 30 } });
  const missing = diagnostics.value.rows.filter(row => row.diagnosticKind === 'missing-expression-member')
    .map(row => [row.source.path.replaceAll('\\', '/'), row.source.start, row.source.end]);
  return {
    owners, sites, bindings: summary.value.runtimeBindings, missing,
    coverage: [summary.coverage, diagnostics.coverage],
  };
}

function readInput(world, state) {
  const { provider, script, view, preserve, project } = state;
  const { digest, ...input } = observeDispatch(world);
  if (!same(input, { provider, script, view, preserve, project })) throw new Error('Input did not reach requested state');
  return digest;
}

// Agreement with another runtime isn't sufficient. Both used to lose
// the same template when its package name differed from the import.
export function discrepancy(state, markup, answer) {
  if (!same(answer.owners, [[state.project], ['@dispatch/shift']])) return 'project-ownership';
  if (state.provider === 'detached') {
    return answer.sites.length || answer.bindings || answer.missing.length ? 'detached-provider' : null;
  }
  const night = state.provider === 'night';
  const file = 'vendor/' + (night ? 'night' : 'shift') + '/shift.html';
  const reader = markup.indexOf('trips[0]');
  const key = night ? state.view : 'driver';
  const field = markup.indexOf('${' + key + '}') + 2;
  if (reader < 0 || field < 2) throw new Error('Missing input anchor in ' + file);
  if (!answer.bindings) return 'lost-template:' + state.provider;
  if (!same(answer.coverage, ['complete', 'complete'])) return 'incomplete-analysis';
  if (!same(answer.sites, [[file, reader, reader + 'trips[0]'.length, 'unchanged']])) return 'linked-reader';
  const expected = night && state.script !== state.view ? [[file, field, field + key.length]] : [];
  return same(answer.missing, expected) ? null : expected.length ? 'missing-read' : 'spurious-read';
}

/** Rebuild the inspected endpoint by a canonical route in a new process.
 * Don't put process-specific generations, handles or session IDs into parity. */
async function cold(state) {
  const world = createDispatchWorld();
  let session;
  try {
    for (const step of canonicalSteps(state)) world.apply(step);
    const digest = readInput(world, state);
    session = new ManagedSemanticWorkspaceSession({ workspaceRoot: world.root });
    const answer = await session.run(({ runtime }) => snapshot(runtime, world.root));
    if (observeDispatch(world).digest !== digest) throw new Error('Cold read wrote application inputs');
    return { digest, answer };
  } finally {
    try { await session?.dispose(); } finally { world.dispose(); }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === ownPath && process.argv[2] === '--cold') {
  console.log(JSON.stringify(await cold(JSON.parse(readFileSync(0, 'utf8')))));
}

export async function replay(steps) {
  if (!steps.includes('inspect')) return { status: 'invalid' };
  const world = createDispatchWorld();
  const evidence = [];
  let session, previous;
  const fail = kind => ({ status: 'fail', signature: 'semantic:' + kind, evidence });
  let state = initialState();
  try {
    for (const step of steps) {
      state = advance(state, step);
      if (step === 'restart') {
        previous?.receipt.dispose();
        previous = undefined;
        await session?.dispose();
        session = undefined;
        continue;
      }
      if (step !== 'inspect') {
        world.apply(step);
        continue;
      }
      const digest = readInput(world, state);
      session ??= new ManagedSemanticWorkspaceSession({ workspaceRoot: world.root });
      const reused = previous ? await session.run(ctx => ctx.tryAbsorbReceipt(previous.receipt)) : null;
      const active = state.provider === 'night' ? world.night : world.entry;
      const markup = readFileSync(path.join(path.dirname(active), 'shift.html'), 'utf8');
      const { value: warm, receipt } = await session.runWithReceipt(({ runtime }) => snapshot(runtime, world.root));
      const old = previous?.state;
      previous?.receipt.dispose();
      previous = { state, receipt };
      if (readInput(world, state) !== digest) throw new Error('Retained read wrote application inputs');
      const fresh = JSON.parse(execFileSync(process.execPath, [ownPath, '--cold'], {
        input: JSON.stringify(state), encoding: 'utf8', windowsHide: true,
      }));
      if (fresh.digest !== digest) throw new Error('Cold comparison reached a different input');
      const equal = same(warm, fresh.answer);
      evidence.push({ state, digest, reused, warm, equal, ...(!equal && { cold: fresh.answer }) });
      if (reused && (old.provider !== state.provider || (state.provider === 'night'
        && (old.script !== state.script || old.view !== state.view)))) return fail('obsolete-receipt');
      const fault = discrepancy(state, markup, warm);
      if (fault) return fail(fault);
      if (!equal) return fail('cold-disagreement:' + Object.keys(warm).find(key => !same(warm[key], fresh.answer[key])));
    }
    return { status: 'pass', evidence };
  } finally {
    previous?.receipt.dispose();
    try { await session?.dispose(); } finally { world.dispose(); }
  }
}
