import { writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';

export default defineConfig(({ isPreview }) => {
  const provider = new SemanticAotArtifactProvider();
  if (isPreview) {
    provider.openBuild = () => {
      writeFileSync('unexpected-preview-analysis', '');
      throw new Error('Static preview must not open the compiler');
    };
  }
  return {
    base: '/sub/',
    // Keep cold-start dependency optimization isolated from previous projects in this npm consumer.
    cacheDir: 'node_modules/.vite',
    plugins: aureliaAot({
      provider,
      conventions: { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true },
      compilationMode: 'strict',
      runtimeConfiguration: 'require-replaceable',
    }),
  };
});
