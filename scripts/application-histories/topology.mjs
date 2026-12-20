import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { ManagedSemanticWorkspaceSession } from '../../packages/semantic-runtime/out/api/managed-workspace-session.js';
import { digest } from '../release-hosts/install.mjs';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

// The two night bases have identical contents but distinct addresses. Keep
// them outside discovery so an authored file cannot pass for a dependency.
function addCompilerInputs(world) {
  const parent = path.dirname(world.root);
  const bases = ['day', 'first', 'second'];
  const file = base => path.join(parent, base + '.json');
  const config = base => JSON.stringify({ extends: '../../../' + base + '.json' });
  const settings = JSON.stringify({ compilerOptions: { allowJs: true, types: [] } });
  const day = path.join(path.dirname(world.entry), 'tsconfig.json');
  const night = path.join(path.dirname(world.night), 'tsconfig.json');
  for (const base of bases) writeFileSync(file(base), settings, { flag: 'wx' });
  writeFileSync(day, config('day'), { flag: 'wx' });
  writeFileSync(night, config('first'), { flag: 'wx' });
  return {
    night,
    select(name) {
      if (readFileSync(night, 'utf8') !== config(name)) writeFileSync(night, config(name));
    },
    observe(name) {
      const shared = observeDispatch(world);
      const inputs = [day, night, ...bases.map(file)].map(input => readFileSync(input, 'utf8'));
      if (!same(inputs, [config('day'), config(name), ...bases.map(() => settings)])) {
        throw new Error('Compiler inputs do not match the requested history');
      }
      return { ...shared, base: name, digest: digest(JSON.stringify([shared.digest, ...inputs])) };
    },
    dependencies(session) {
      return bases.filter(base => session.mayDependOnFileContent(file(base)));
    },
  };
}

export async function replay(steps) {
  const world = createDispatchWorld();
  const evidence = [];
  let session, held;
  async function close() {
    held?.receipt.dispose();
    held = undefined;
    await session?.dispose();
    session = undefined;
  }
  try {
    const input = addCompilerInputs(world);
    let base = 'first';
    for (const step of steps) {
      if (step === 'restart') {
        await close();
      } else if (step === 'extend' || step === 'undoExtend') {
        base = step === 'extend' ? 'second' : 'first';
        input.select(base);
      } else if (step === 'inspect') {
        const state = input.observe(base);
        session ??= new ManagedSemanticWorkspaceSession({ workspaceRoot: world.root });
        const reused = held ? await session.run(ctx => ctx.tryAbsorbReceipt(held.receipt)) : null;
        const { value, receipt } = await session.runWithReceipt(ctx => {
          // A summary alone need not depend on the exact text of an
          // equivalent config. Pin the caller's actual settings read.
          const settings = ctx.readSourceText(input.night);
          const keys = ctx.runtime.summary({ projectPage: { size: 10 } }).value.projects.map(p => p.projectKey);
          const owners = [world.entry, world.night].map(sourceFilePath =>
            ctx.runtime.authoredSourceOwnership({ sourceFilePath }).value.owners.map(o => o.projectKey));
          return { keys, owners, settings };
        });
        const old = held?.state;
        held?.receipt.dispose();
        held = { state, receipt };
        const dependencies = input.dependencies(session);
        if (!same(input.observe(base), state)) throw new Error('Inspection changed the workspace');
        evidence.push({ state, keys: value.keys, owners: value.owners, dependencies, reused });
        const fail = kind => ({ status: 'fail', signature: 'topology:' + kind, evidence });
        if (!same(value.keys, ['dispatch-counter', state.project, '@dispatch/shift'])
          || !same(value.owners, [['@dispatch/shift'], [state.project]])) return fail('owner-mismatch');
        if (value.settings !== readFileSync(input.night, 'utf8')) return fail('stale-config');
        if (reused && (old.base !== base || old.project !== state.project)) return fail('obsolete-receipt');
        if (!dependencies.includes('day') || !dependencies.includes(base)) return fail('missing-dependency');
        if (dependencies.length !== 2) return fail('retired-dependency');
      } else {
        world.apply(step);
      }
    }
    return { status: evidence.length ? 'pass' : 'invalid', evidence };
  } finally {
    try { await close(); } finally { world.dispose(); }
  }
}
