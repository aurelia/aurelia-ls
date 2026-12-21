// An app, not an oracle. Consumers supply the actual framework installation;
// the same locations can drive an editor, a saved-file query and a browser.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function routingApp(name, title, { language = 'ts', version = '2.0.0-rc.2', profile: frameworkProfile, router = true } = {}) {
  assert.match(name, /^[a-z][a-z-]+$/);
  assert.ok(['ts', 'js'].includes(language));
  const files = {};
  const cases = [];
  const json = data => JSON.stringify(data, null, 2) + '\n';
  const module = name => 'src/' + name + '.' + language;
  const html = name => 'src/' + name + '.html';
  files['package.json'] = json({ name, private: true, type: 'module', dependencies: {
    '@aurelia/kernel': version, ...(router ? { '@aurelia/router': version } : {}), '@aurelia/runtime-html': version,
  } });
  files['tsconfig.json'] = json({ compilerOptions: {
    module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', allowJs: language === 'js',
    strict: true, skipLibCheck: true, noEmit: true, types: [],
  }, include: ['src'] });
  if (frameworkProfile) files['aurelia.project.json'] = json({ version: 2, frameworkProfile });
  if (language === 'ts') files['src/html.d.ts'] = "declare module '*.html' { const text: string; export default text; }\n";
  files['index.html'] = `<!doctype html>
<html lang="en"><head><base href="/"><title>${title}</title></head>
<body><main id="app"></main><script type="module" src="/` + module('main') + '"></script></body></html>\n';
  files[module('main')] = `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
${router ? "import { RouterConfiguration } from '@aurelia/router';\n" : ''}import { App } from './app';

const host = document.getElementById('app');
if (!host) throw new Error('Missing application host');
await new Aurelia().register(StandardConfiguration${router ? ', RouterConfiguration' : ''}).app({ host, component: App }).start();
`;

  function add(id, kind, file, marker, token, selector = '#' + id) {
    const source = files[file];
    const found = source.indexOf(marker);
    assert.ok(found >= 0 && found === source.lastIndexOf(marker) && marker.includes(token), id);
    const start = found + marker.lastIndexOf(token);
    const prefix = source.slice(0, start + (token.length > 1 ? 1 : 0)).split('\n');
    const position = { line: prefix.length - 1, character: prefix.at(-1).length };
    cases.push({ id, kind, file, token, start, end: start + token.length, position, selector });
  }
  return { files, cases, module, html, language, version, add, stage: () => stage(name, files, cases) };
}

function stage(name, files, cases) {
  const base = realpathSync.native(tmpdir());
  assert.notEqual(base, path.parse(base).root);
  const root = mkdtempSync(path.join(base, name + '-'));
  const dispose = () => rmSync(root, { force: true, recursive: true });
  try {
    mkdirSync(path.join(root, 'src'));
    for (const [file, contents] of Object.entries(files)) {
      assert.match(file, /^(?:src\/)?[a-z][a-z.-]*$/);
      writeFileSync(path.join(root, file), contents, { flag: 'wx' });
    }
    return { root, dispose, files, cases };
  } catch (error) { dispose(); throw error; }
}
