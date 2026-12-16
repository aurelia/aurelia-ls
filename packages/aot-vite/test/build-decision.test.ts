import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { buildDecision } from '../src/build-decision.js';
import { createAotBuildReceipt, formatAotBuildDecision, type AotBuildSession } from '../src/index.js';

const requested = {
  root: resolve('desk'), mode: 'production', compilerTarget: 'rc2',
  compilationMode: 'strict', runtimeConfiguration: 'require-replaceable',
} as const;
const carrier = resolve(requested.root, 'src/shared.ts');
const selected = {
  definitionName: 'tile', sourcePath: resolve(requested.root, 'src/part.html'),
  carrierSourcePath: carrier, start: 0, end: 73, disposition: 'compile',
} as const;

it('distinguishes compilation, module claims, tree shaking and retained code for the same tag', () => {
  const resources = ['used', 'unused', 'changed', 'other-carrier', 'pending', 'absent'].map(key => ({
    ...selected, compilerVariantKey: key, resourceKey: 'owner-' + key, digest: key === 'pending' ? null : 'original',
  }));
  const receipt = createAotBuildReceipt({
    environmentName: 'client',
    artifacts: resources.slice(0, -1).map(({ definitionName, resourceKey, compilerVariantKey: key }) => ({
      sourcePath: key === 'other-carrier' ? resolve('other.ts') : carrier,
      definitionName, resourceKey, compilerVariantKey: key, virtualId: key,
      digest: key === 'changed' ? 'intervened' : 'original',
    })),
    graph: resources.slice(0, 4).map(({ compilerVariantKey: id }) => ({
      id, isEntry: false, importedIds: [], dynamicallyImportedIds: [], importers: [], dynamicImporters: [],
    })),
    chunks: [{
      fileName: 'app.js', isEntry: true, imports: [], dynamicImports: [],
      modules: resources.slice(0, 4).map(({ compilerVariantKey: id }) => ({ id, renderedLength: id === 'unused' ? 0 : 1 })),
    }],
  });
  const session: AotBuildSession = {
    async artifactFor() { throw new Error('must not emit for a report'); },
    describeCompilation: () => ({
      generation: 'one', fallbackScope: 'none', runtimeConfiguration: 'require-replaceable', resources, occurrences: [],
    }),
  };
  const decision = buildDecision(receipt, requested, session);
  expect(decision.compilation?.resources.map(r => [r.output, r.chunks])).toEqual([
    ['retained', ['app.js']], ['not-rendered', []], ['mismatch', []], ['mismatch', []],
    ['unobserved', []], ['unobserved', []],
  ]);
  expect(formatAotBuildDecision(decision)).toContain('tile (src/part.html@0..73): compile · retained in app.js');
  // Legacy/custom providers keep their v1 receipts; a request is not an implicit success.
  const unsupported = buildDecision(receipt, requested, { artifactFor: session.artifactFor });
  expect(unsupported.compilation).toBeNull();
  expect(formatAotBuildDecision(unsupported)).toContain('No compilation decisions reported');
});
