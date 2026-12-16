// Copied to an independent npm project by probe-private-install.mjs.
// No workspace aliases, source imports, or assurance adapter inside this build.
import assert from 'node:assert/strict';
import { build } from 'vite';
import aurelia from '@aurelia/vite-plugin';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot, type AotBuildDecision, type AotBuildReceipt } from '@aurelia-ls/aot-vite';

const lane = process.argv[2];
assert.ok(lane === 'jit' || lane === 'strict' || lane === 'compatible');
const provider = new SemanticAotArtifactProvider();
export let graph: AotBuildReceipt | undefined;
export let decision: AotBuildDecision | undefined;
const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
const plugins = lane === 'jit'
  ? aurelia({ ...conventions, useDev: false, hmr: false })
  : aureliaAot({
    provider, conventions, compilationMode: lane, runtimeConfiguration: 'require-replaceable',
    receipt: {
      fileName: false,
      onReceipt(value, selected) {
        assert.equal(graph, undefined, 'Expected one output graph');
        graph = value;
        decision = selected;
      },
    },
  });
export const output = await build({
  configFile: false, mode: 'production', plugins,
  define: { __AOT_ASSURANCE_LANE__: JSON.stringify(lane === 'jit' ? 'jit' : 'aot') },
  // Keep the first build out of the next compiler's authored inputs.
  build: { outDir: 'dist/' + lane, sourcemap: true, minify: true },
});
export const evidence = lane === 'jit' ? null : provider.evidence();
if (lane !== 'jit') {
  assert.ok(evidence, 'Missing installed provider evidence');
  assert.ok(graph, 'Missing installed adapter graph');
  assert.ok(decision?.compilation, 'Missing installed compiler decision');
  assert.equal(decision.requested.compilationMode, lane);
  assert.equal(decision.compilation.generation, evidence.generation);
}
