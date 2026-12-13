import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { aureliaAot } from '@aurelia-ls/aot-vite';
import official from '@aurelia/vite-plugin';
import { chromium } from 'playwright';
import { build } from 'vite';
import { StaticBuildServer } from '../out/server.js';

const framework = resolve(import.meta.dirname, '../../../aurelia/packages');

test('a separate resource script cannot rename a selected or newly visible attribute after admission', async t => {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-attribute-revision-'));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  });
  const put = (path, text) => writeFile(resolve(root, path), text);
  const stamp = name => `import { customAttribute } from 'aurelia';
@customAttribute('${name}')
export class Marker { attached() { document.title = 'active'; } }`;
  const neighbor = value => `export const label = '${value}';`;
  await mkdir(resolve(root, 'src'));
  await put('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true,
      paths: {
        aurelia: [resolve(framework, 'aurelia/dist/types/index.d.ts')],
        '@aurelia/*': [resolve(framework, '*/dist/types/index.d.ts')],
      },
    },
    include: ['src'],
  }));
  await put('index.html', '<!doctype html><title>plain</title><my-app></my-app><script type="module" src="/src/main.ts"></script>');
  await put('src/main.ts', `import Aurelia from 'aurelia';
import { MyApp } from './my-app';
import { label } from './neighbor';
await Aurelia.app(MyApp).start();
document.body.dataset.label = label;`);
  await put('src/my-app.ts', `import { customElement } from 'aurelia';
import { Marker } from './stamp';
@customElement({ name: 'my-app', template: '<p stamp>content</p>', dependencies: [Marker] })
export class MyApp {}`);
  await put('src/stamp.ts', stamp('stamp'));
  await put('src/neighbor.ts', neighbor('before'));
  const outDir = resolve(root, 'dist');

  async function compile(edit, lane = 'strict') {
    const semantic = new SemanticAotArtifactProvider();
    const provider = {
      async openBuild(request) {
        const session = await semantic.openBuild(request);
        await edit?.();
        return session;
      },
    };
    const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
    await build({
      root, configFile: false, mode: 'production', logLevel: 'silent',
      plugins: lane === 'jit' ? official({ ...conventions, useDev: false }) : aureliaAot({
        provider, runtimeConfiguration: 'require-replaceable', conventions,
      }),
      resolve: {
        alias: Object.fromEntries(['aurelia', 'kernel', 'runtime-html', 'expression-parser', 'runtime', 'template-compiler', 'platform', 'platform-browser']
          .map(name => [name === 'aurelia' ? name : '@aurelia/' + name, resolve(framework, name, 'dist/esm/index.mjs')])),
      },
      build: { outDir, sourcemap: true, minify: true },
    });
    const evidence = semantic.evidence();
    if (lane === 'strict') {
      assert.equal(evidence.artifacts.length, 1);
      assert.equal(evidence.compilation.fallbackScope, 'none');
    }
    const page = await browser.newPage();
    const server = new StaticBuildServer(outDir);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(await server.start());
      assert.deepEqual(errors, []);
      assert.equal(await page.locator('p').textContent(), 'content');
      return {
        title: await page.title(), label: await page.locator('body').getAttribute('data-label'),
        digest: evidence?.artifacts[0].digest,
      };
    } finally {
      await page.close();
      await server.close();
    }
  }

  const control = await compile();
  assert.equal(control.title, 'active');
  assert.equal(control.label, 'before');
  // Imported, but neither a resource nor a registration/patch owner. The new value may flow to the app.
  const neighborEdit = await compile(() => put('src/neighbor.ts', neighbor('after')));
  assert.deepEqual(neighborEdit, { ...control, label: 'after' });
  await assert.rejects(compile(() => put('src/stamp.ts', stamp('stomp'))), /stamp\.ts.*differs from the admitted AOT build input/);
  const changed = await compile();
  assert.equal(changed.title, 'plain');
  assert.notEqual(changed.digest, control.digest);
  // A formerly negative resource lookup can also change the already-compiled DOM.
  await assert.rejects(compile(() => put('src/stamp.ts', stamp('stamp'))), /stamp\.ts.*differs from the admitted AOT build input/);
  assert.deepEqual(await compile(), neighborEdit);

  // The actual name input can live in neither the CE nor the attribute's declaring file.
  const key = name => `export const key = ('${name}' as const);`;
  for (const argument of ['key', '{ name: key }']) {
    await put('src/keys.ts', key('stamp'));
    await put('src/stamp.ts', "import { key } from './keys';\n"
      + stamp('stamp').replace("@customAttribute('stamp')", `@customAttribute(${argument})`));
    assert.equal((await compile(undefined, 'jit')).title, 'active');
    assert.equal((await compile()).title, 'active');
    await assert.rejects(compile(() => put('src/keys.ts', key('stomp'))), /keys\.ts.*differs from the admitted AOT build input/);
    assert.equal((await compile()).title, 'plain');
  }

  // The field's owner and the literal it selects are independent inputs. Changing either
  // used to produce an admitted payload for stamp paired with a runtime definition for stomp.
  const metadata = field => `import { key, other } from './keys'; export const meta = { name: ${field} };`;
  await put('src/keys.ts', key('stamp') + "export const other = 'stomp';");
  await put('src/metadata.ts', metadata('key'));
  await put('src/stamp.ts', "import { meta } from './metadata';\n"
    + stamp('stamp').replace("@customAttribute('stamp')", '@customAttribute(meta)'));
  assert.equal((await compile(undefined, 'jit')).title, 'active');
  assert.equal((await compile()).title, 'active');
  await assert.rejects(compile(() => put('src/metadata.ts', metadata('other'))), /metadata\.ts.*differs from the admitted AOT build input/);
  assert.equal((await compile()).title, 'plain');
  await assert.rejects(compile(() => put('src/keys.ts', key('stamp') + "export const other = 'stamp';")),
    /keys\.ts.*differs from the admitted AOT build input/);
  assert.equal((await compile()).title, 'active');
});
