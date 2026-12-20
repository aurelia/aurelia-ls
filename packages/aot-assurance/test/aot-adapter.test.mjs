import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { toAotTemplateSpecifier } from '@aurelia-ls/aot-vite';
import { createAotAssuranceAdapter } from '../out/aot-adapter.js';

const script = '/app/src/card.ts';
const view = toAotTemplateSpecifier('/app/src/card.html');
const resolved = '/resolved/card.js';
const payload = {
  carrierSourcePath: script, resourceKey: 'card', compilerVariantKey: 'variant', definitionName: 'card',
  payloadSpecifier: 'virtual:card', payloadDigest: 'original',
};
const instruction = '{ "type": 30, "from": "label" }';

// Keep Vite's actual resolution, claim, digest and retirement checks. Only the
// input session is synthetic; it uses receiver-sensitive members like the real one.
class Session {
  #closed = false;
  get closed() { return this.#closed; }
  close() { this.#closed = true; }
  get advisories() { return this.#closed ? [{ message: 'closed' }] : []; }
  get watchFiles() { return this.#closed ? [] : [import.meta.filename]; }
  isCurrent() { return false; }
  packageImportsFor() { return null; }
  async transformSource({ sourcePath, code }) {
    return {
      sourcePath, code, digest: 'source', map: null, runtimeModuleSpecifier: 'virtual:runtime',
      resources: [{ ...payload, carrierKind: 'decorator', carrierStart: 0, carrierEnd: 1 }],
      configurations: [], browserFacades: [],
    };
  }
  async artifactFor({ sourcePath }) {
    return { sourcePath, code: 'export { template } from "virtual:card"', map: null, digest: 'bridge', payload };
  }
  async virtualModuleFor({ specifier }) {
    return { specifier, code: instruction, map: null, digest: 'original' };
  }
}

async function open(t, session, falsifier, watch = false) {
  t.mock.method(SemanticAotArtifactProvider.prototype, 'openBuild', async () => session);
  const adapter = createAotAssuranceAdapter({ sourceRoot: '/app/src', falsifier });
  const plugin = name => adapter.plugins.find(p => p.name === 'aurelia-aot:' + name);
  const guard = plugin('guard');
  const config = { root: '/app', mode: 'production', consumer: 'client', build: { ssr: false, watch, sourcemap: true } };
  const watched = [];
  const ctx = {
    environment: { name: 'client', config }, resolve: async () => ({ id: resolved }),
    addWatchFile: file => watched.push(file), getModuleIds: () => [], emitFile() {},
  };
  guard.configResolved(config);
  guard.buildStart.handler.call(ctx);
  if (watch) t.after(() => guard.closeWatcher.call(ctx));
  const sources = plugin('sources');
  await sources.buildStart.call(ctx);
  return {
    watched,
    template: () => plugin('artifacts').load.call(ctx, view, {}),
    carrier: () => sources.transform.call(ctx, 'class Card {}', script, {}),
    async load(specifier) {
      const { id } = await sources.resolveId.call(ctx, specifier, script, {});
      return sources.load.call(ctx, id, {});
    },
    async fail() { await guard.buildEnd.call(ctx, new Error('test build failed')); },
    publish: () => guard.generateBundle.call(ctx),
    async evidence(renderedLength) {
      await plugin('receipt').generateBundle.call(ctx, {}, {});
      return adapter.readEvidence([{ moduleId: view, renderedLength }]);
    },
  };
}

for (const falsifier of [undefined, 'mutate-instruction']) {
  test(`package authority and failure cleanup survive ${falsifier ?? 'ordinary delivery'}`, async t => {
    const session = new Session();
    session.packageImportsFor = () => ({ imports: [{ specifier: 'card-kit', sourcePath: '/approved/card.js' }] });
    const hooks = await open(t, session, falsifier);
    const error = await hooks.carrier().catch(reason => reason);
    await hooks.fail();
    assert.deepEqual({ code: error.code, closed: session.closed }, { code: 'AOT_VITE_SOURCE_AUTHORITY', closed: true });
    assert.match(error.message, /card-kit.*resolved/);
  });

  test(`bridge and carrier agree on one payload during ${falsifier ?? 'ordinary delivery'}`, async t => {
    const session = new Session();
    const owned = [];
    session.packageImportsFor = ({ sourcePath }) => sourcePath === script
      ? { imports: [{ specifier: 'card-kit', sourcePath: resolved }] } : null;
    session.ownsSource = ({ sourcePath }) => { owned.push(sourcePath); return true; };
    const hooks = await open(t, session, falsifier);
    await hooks.template();
    const code = falsifier ? '{ "type": 9999, "from": "label" }' : instruction;
    assert.equal((await hooks.load(payload.payloadSpecifier)).code, code);
    await hooks.carrier();
    assert.ok(owned.includes(resolved) && owned.includes(script));
    assert.equal((await hooks.load('virtual:runtime')).code, instruction);
    assert.equal((await hooks.load(payload.payloadSpecifier)).code, code);
  });
}

test('a tampered payload cannot claim another digest, even under a falsifier', async t => {
  const session = new Session();
  session.virtualModuleFor = async specifier => ({ ...specifier, code: instruction, map: null, digest: 'stale' });
  const hooks = await open(t, session, 'mutate-instruction');
  await hooks.carrier();
  await hooks.template();
  await assert.rejects(hooks.load(payload.payloadSpecifier), /returned digest.*stale.*expected.*original/);
});

test('a receiver-sensitive watch getter and freshness check still prevent publication', async t => {
  const session = new Session();
  const hooks = await open(t, session, 'restore-needs-compile', true);
  assert.deepEqual(hooks.watched, [import.meta.filename]);
  await assert.rejects(hooks.publish(), /stale watch build/);
  assert.equal(session.closed, true);
});

const root = 'Object.assign($definition0, { needsCompile: false });';
const nested = 'Object.assign($definition1, {});\n';
const digest = text => createHash('sha256').update(text).digest('hex');
for (const [mode, input, expected] of [
  ['drop-nested-definition', nested + root, root],
  ['restore-needs-compile', root, 'Object.assign($definition0, { "needsCompile": true });'],
  ['drop-nested-definition', root, root],
]) {
  test(`${mode} needs a real change on a rendered template: ${input === expected ? 'absent' : 'present'}`, async t => {
    const session = new Session();
    const { carrierSourcePath, resourceKey, compilerVariantKey, definitionName } = payload;
    const resource = { carrierSourcePath, resourceKey, compilerVariantKey, definitionName };
    const artifact = { resource, code: input, digest: 'compiled', map: { sources: ['card.html'] } };
    session.artifactFor = async request => ({ ...request, ...artifact });
    t.mock.method(SemanticAotArtifactProvider.prototype, 'evidence', () => ({
      compilation: { preserved: [] }, runtimeConfiguration: { occurrences: [], modules: [] },
      artifacts: [{ ...resource, ...artifact }],
    }));
    const hooks = await open(t, session, mode);
    assert.equal((await hooks.template()).code, expected);
    if (input === expected) {
      await assert.rejects(hooks.evidence(expected.length), /did not mutate any emitted payload/);
    } else {
      await assert.rejects(hooks.evidence(0), /No rendered production chunk/);
      const evidence = await hooks.evidence(expected.length);
      assert.equal(evidence.artifacts[0].moduleId, view);
      assert.deepEqual(evidence.intervention, {
        mode, changes: [{ role: 'definition', moduleId: view, beforeSha256: digest(input), afterSha256: digest(expected) }],
      });
    }
  });
}

test('a rendered module and matching variant cannot cover for another resource or digest', async t => {
  const session = new Session();
  const { carrierSourcePath, resourceKey, compilerVariantKey, definitionName } = payload;
  const resource = { carrierSourcePath, resourceKey, compilerVariantKey, definitionName };
  const artifact = { ...resource, code: root, digest: 'compiled', map: { sources: ['card.html'] } };
  session.artifactFor = async request => ({ ...request, ...artifact, resource });
  let override;
  t.mock.method(SemanticAotArtifactProvider.prototype, 'evidence', () => ({
    compilation: { preserved: [] }, runtimeConfiguration: { occurrences: [], modules: [] },
    artifacts: [{ ...artifact, ...override }],
  }));
  const hooks = await open(t, session);
  await hooks.template();
  for (override of [{ digest: 'other' }, { definitionName: 'other' }, { resourceKey: 'other' }, { carrierSourcePath: '/sibling.ts' }]) {
    await assert.rejects(hooks.evidence(root.length), /receipt did not match/);
  }
  override = {};
  assert.equal((await hooks.evidence(root.length)).intervention, undefined);
});
