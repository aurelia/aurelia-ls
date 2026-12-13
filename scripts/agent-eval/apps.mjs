import { dependencies, hash, json } from './kit.mjs';

const config = `import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022' },
  plugins: [{
    name: 'component-views',
    enforce: 'pre',
    resolveId(id, importer) {
      if (importer && id.startsWith('.') && id.endsWith('.html')) {
        return this.resolve(id + '?raw', importer, { skipSelf: true });
      }
    },
  }],
});
`;

const readme = `# Local development

The dependencies are installed. Run these commands from this directory:

- \`npm run check\` checks the TypeScript.
- \`npm run build\` bundles the application.
- \`npm run dev\` starts the local Vite server.

The templates are imported as HTML strings. The type checker is not a browser test.
`;

export function appFiles(name, cohort, source) {
  const version = cohort === 'rc1' ? '2.0.0-rc.1' : '2.0.0-rc.2';
  return {
    'package.json': json({
      name, private: true, type: 'module',
      scripts: { check: 'tsc --noEmit', build: 'vite build', dev: 'vite' },
      ...dependencies(version),
    }),
    'README.md': readme,
    'tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [],
        strict: true, skipLibCheck: true, noEmit: true, allowJs: true,
      },
      include: ['src'],
    }),
    'vite.config.mjs': config,
    'index.html': '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><base href="/"><title>Parcel desk</title></head>\n' +
      '<body><app-root></app-root><script type="module" src="/src/main.ts"></script></body></html>\n',
    'src/views.d.ts': "declare module '*.html' { const template: string; export default template; }\n",
    'src/main.ts': `import Aurelia from 'aurelia';
import { App } from './app';

void Aurelia.app({ host: document.querySelector('app-root')!, component: App }).start();
`,
    ...source,
  };
}

export function materialize(task) {
  const roots = task.roots ?? { '': 'rc2' };
  const files = {};
  for (const [prefix, cohort] of Object.entries(roots)) {
    const app = appFiles(prefix.split('/').filter(Boolean).at(-1) ?? 'parcel-desk', cohort, {});
    for (const [name, content] of Object.entries(app)) files[prefix + name] = content;
  }
  Object.assign(files, task.files);
  return { files, roots, sourceDigest: hash(JSON.stringify(Object.entries(files).sort())) };
}
