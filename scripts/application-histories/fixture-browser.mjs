import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

// Each visit owns a fresh stage and browser context. Bundle the authored
// app with a case-specific observer and check the actual framework entries.
export async function visitApp(browser, app, modules, { origin, entry, fallback }, exercise) {
  let page;
  try {
    page = await browser.newPage({ serviceWorkers: 'block', offline: true });
    const errors = [];
    const documents = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(7500);
    const main = Object.keys(app.files).find(file => /^src\/main\.[jt]s$/.test(file));
    assert.ok(main);
    const routed = '@aurelia/router' in JSON.parse(app.files['package.json']).dependencies;
    const bundle = await build({
      absWorkingDir: app.root, nodePaths: [modules], bundle: true, write: false, metafile: true,
      target: 'es2022', format: 'esm', loader: { '.html': 'text' },
      stdin: {
        resolveDir: app.root,
        contents: entry(main, routed) + '\nwindow.fixtureReady = true;',
      },
    });
    const inputs = new Set(Object.keys(bundle.metafile.inputs).filter(f => f !== '<stdin>')
      .map(file => realpathSync(path.resolve(app.root, file))));
    const uses = name => {
      const entryFile = path.join(modules, '@aurelia', name, 'dist/esm/index.mjs');
      return existsSync(entryFile) && inputs.has(realpathSync(entryFile));
    };
    assert.ok(inputs.has(realpathSync(path.join(app.root, main))));
    assert.ok(uses('runtime-html') && uses('runtime') && uses('template-compiler'));
    assert.equal(uses('router'), routed);
    const shell = readFileSync(path.join(app.root, 'index.html'), 'utf8');
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/' + main) {
        return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      }
      if (route.request().resourceType() !== 'document') return route.abort();
      documents.push(url.pathname);
      if (url.pathname !== '/' && !fallback) return route.abort();
      return route.fulfill({ contentType: 'text/html', body: url.pathname === '/' ? shell : fallback });
    });
    await page.goto(origin);
    await page.waitForFunction(() => globalThis.fixtureReady);
    assert.deepEqual(errors, []);
    const result = await exercise(page);
    return { ...result, documents, errors };
  } finally {
    try { await page?.close(); } finally { app.dispose(); }
  }
}
