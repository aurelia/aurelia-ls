// Copied to an independent npm project by probe-private-install.mjs.
// No workspace aliases, source imports, or assurance adapter inside this build.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { build } from 'vite';
import aurelia from '@aurelia/vite-plugin';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';

const lane = process.argv[2];
assert.ok(lane === 'jit' || lane === 'strict' || lane === 'compatible');
const provider = new SemanticAotArtifactProvider();
const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
const plugins = lane === 'jit'
  ? aurelia({ ...conventions, useDev: false, hmr: false })
  : aureliaAot({
    provider, conventions, compilationMode: lane, runtimeConfiguration: 'require-replaceable', receipt: {},
  });
await build({
  configFile: false, mode: 'production', plugins,
  define: { __AOT_ASSURANCE_LANE__: JSON.stringify(lane === 'jit' ? 'jit' : 'aot') },
  build: { outDir: 'dist-' + lane, sourcemap: true, minify: true },
});
if (lane !== 'jit') {
  const evidence = provider.evidence();
  assert.ok(evidence, 'Missing installed provider evidence');
  writeFileSync('evidence-' + lane + '.json', JSON.stringify(evidence, null, 2));
}
