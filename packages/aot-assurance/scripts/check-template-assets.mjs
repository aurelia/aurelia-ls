// Run against a standalone installation of the paired post-RC Aurelia packages and the private AOT tarballs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { StaticBuildServer } from '../out/server.js';

const [, , directory] = process.argv;
assert.ok(directory, 'Supply a consumer with the post-RC.2 preview installed.');
const stage = mkdtempSync(join(resolve(directory), 'asset-check-'));
const root = join(stage, 'app');
const put = (path, text) => writeFileSync(join(root, path), text);
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="9"><rect id="mark" width="17" height="9"/></svg>';
const hash = data => createHash('sha256').update(data).digest('hex');
const browser = await chromium.launch();

try {
  writeFileSync(join(stage, 'tools.mjs'), `export { build } from 'vite';
export { default as official } from '@aurelia/vite-plugin';
export { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
export { aureliaAot } from '@aurelia-ls/aot-vite';`);
  const { build, official, aureliaAot, SemanticAotArtifactProvider } = await import(pathToFileURL(join(stage, 'tools.mjs')));
  for (const dir of ['src/img', 'src/views/media']) mkdirSync(join(root, dir), { recursive: true });
  put('tsconfig.json', JSON.stringify({
    compilerOptions: { target: 'ES2023', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true },
    include: ['src'],
  }));
  put('index.html', '<!doctype html><my-app></my-app><script type="module" src="/src/main.ts"></script>');
  put('src/main.ts', "import Aurelia from 'aurelia'; import { MyApp } from './my-app'; await Aurelia.app(MyApp).start();");
  put('src/my-app.ts', "export class MyApp { message = 'live'; dynamic = '#fragment'; }");
  put('src/img/leaf.svg', svg);
  put('src/views/media/card.svg', svg.replaceAll('17', '19'));
  put('src/views/card.html', '<img id="patch" src="./media/card.svg?theme=red#mark">');
  const card = (hook = '') => put('src/item-card.ts', `import { customElement } from 'aurelia';
import template from './views/card.html';
@customElement({ name: 'item-card', template })
export class ItemCard { ${hook} }`);
  card();
  const url = './img/leaf.svg?v=1&amp;x=2#mark';
  const markup = [
    '<import from="./item-card"></import><main>',
    '<img id="hero" if.bind="message" src="' + url + '">',
    '<img id="set" srcset="data:image/gif;base64,QQ== 3x, ' + url + ' 1x">',
    '<svg><use xlink:href="./img/leaf.svg#mark"></use></svg>',
    '<img id="ignored" au-vite-ignore src="./img/ignore.svg">',
    '<img id="dynamic" src.bind="dynamic"><p>${message}</p><item-card></item-card></main>',
  ].join('\n');
  put('src/my-app.html', markup);
  async function run(lane, variant, policy, observe = false) {
    const provider = new SemanticAotArtifactProvider();
    const conventions = { include: '**/src/**/*.{ts,js,html}', useDev: false, transformStandardDecorators: true,
      ...(policy === undefined ? {} : { templateAssets: policy }) };
    const deployment = join(stage, 'dist', variant + lane);
    const warnings = [];
    const output = await build({
      root, configFile: false, logLevel: 'silent', mode: 'production', base: '/sub/',
      plugins: lane === 'jit' ? official(conventions) : aureliaAot({
        conventions, provider, compilerTarget: 'post-rc2-preview',
        compilationMode: lane === 'compatible' ? 'compatible' : 'strict', runtimeConfiguration: 'require-replaceable',
      }),
      build: {
        minify: true, sourcemap: true, outDir: join(deployment, 'sub'), assetsInlineLimit: 0,
        rolldownOptions: { onwarn(warning) { warnings.push(warning.message); } },
      },
    });
    const chunks = output.output.filter(file => file.type === 'chunk');
    const assets = output.output.filter(file => file.fileName.endsWith('.svg')).map(file => file.fileName).sort();
    const evidence = provider.evidence();
    if (lane === 'strict') {
      assert.equal(evidence.compilation.fallbackScope, 'none');
      assert.equal(evidence.artifacts.length, 2);
      for (const template of ['my-app.html', 'views/card.html']) {
        assert.ok(chunks.some(chunk => chunk.map?.sources.some(path => path.endsWith(template))), template);
      }
    } else if (lane === 'compatible') {
      assert.equal(evidence.compilation.fallbackScope, 'application');
      assert.equal(evidence.artifacts.length, 0);
    }
    const row = { variant, lane, assets, warnings: warnings.filter(w => /template asset/i.test(w)),
      compiled: evidence?.artifacts.length, digest: hash(chunks.map(chunk => chunk.code).join('')) };
    console.log(JSON.stringify(row));
    if (!observe) return row;
    const server = new StaticBuildServer(deployment);
    const page = await browser.newPage();
    const fetched = [];
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (r.url().includes('/sub/assets/') && r.url().includes('.svg')) fetched.push(r); });
    try {
      await page.goto((await server.start()) + '/sub/index.html');
      await page.waitForSelector('#patch', { state: 'attached', timeout: 5000 }).catch(() => {});
      assert.deepEqual(errors, []);
      const result = await page.evaluate(() => ({
        message: document.querySelector('p')?.textContent,
        seen: document.querySelector('item-card')?.getAttribute('data-seen'),
        hero: document.querySelector('#hero')?.getAttribute('src'),
        width: document.querySelector('#hero')?.naturalWidth,
        card: document.querySelector('#patch')?.getAttribute('src'),
        cardWidth: document.querySelector('#patch')?.naturalWidth,
        set: document.querySelector('#set')?.getAttribute('srcset'),
        icon: document.querySelector('use')?.getAttribute('xlink:href'),
        ignored: document.querySelector('#ignored')?.getAttribute('src'),
        marker: document.querySelector('#ignored')?.hasAttribute('au-vite-ignore'),
        dynamic: document.querySelector('#dynamic')?.getAttribute('src'),
      }));
      assert.equal(result.message, 'live');
      assert.equal(result.dynamic, '#fragment');
      assert.equal(result.ignored, './img/ignore.svg');
      if (policy !== false) {
        assert.equal(result.width, 17);
        assert.equal(result.cardWidth, 19);
        assert.match(result.hero, /^\/sub\/assets\/leaf-[^?]+\.svg\?v=1&x=2#mark$/);
        assert.match(result.card, /^\/sub\/assets\/card-[^?]+\.svg\?theme=red#mark$/);
        assert.equal(result.set, 'data:image/gif;base64,QQ== 3x, ' + result.hero + ' 1x');
        assert.equal(result.icon, result.hero.split('?')[0] + '#mark');
        assert.equal(result.marker, false);
        for (const [image, bytes] of [[result.hero, svg], [result.card, svg.replaceAll('17', '19')]]) {
          const response = fetched.find(r => r.url().endsWith(image.split('#')[0]));
          assert.equal(response?.status(), 200);
          assert.equal(hash(await response.body()), hash(bytes));
        }
      } else {
        assert.deepEqual(assets, []);
        assert.equal(result.marker, true);
        assert.equal(result.hero, './img/leaf.svg?v=1&x=2#mark');
      }
      console.log(JSON.stringify({ lane, variant, result }));
      return result;
    } finally {
      await page.close();
      await server.close();
    }
  }

  for (const [variant, policy] of [['default', undefined], ['disabled', false]]) {
    const expected = await run('jit', variant, policy, true);
    assert.deepEqual(await run('strict', variant, policy, true), expected);
  }
  put('src/my-app.html', markup.replaceAll('leaf.svg', 'missing.svg'));
  for (const lane of ['jit', 'strict']) {
    await assert.rejects(run(lane, 'missing', { onMissing: 'error' }), /missing\.svg/);
    const warned = await run(lane, 'warn');
    assert.equal(warned.warnings.length, 1);
    assert.equal((await run(lane, 'ignored', { onMissing: 'ignore' })).warnings.length, 0);
  }
  put('src/img/missing.svg', svg);
  assert.equal((await run('strict', 'repair', { onMissing: 'error' })).assets.length, 2);
  put('src/my-app.html', markup);
  card('static processContent(node: HTMLElement) { node.getBoundingClientRect(); }');
  const control = await run('jit', 'fallback', undefined, true);
  assert.deepEqual(await run('compatible', 'fallback', undefined, true), control);

  // The official loader rewrites before processContent runs. A late DOM write must not
  // silently disagree with an earlier observation, including presence of the opt-out marker.
  for (const [mode, attribute, read] of [
    ['read', 'src="' + url + '"', "image.getAttribute('src')"],
    ['marker', 'au-vite-ignore src="./ignore.svg"', "image.hasAttribute('au-vite-ignore') ? 'present' : 'absent'"],
  ]) {
    // The second occurrence has a non-BMP character before it and an earlier CRLF. The diagnostic
    // must use the exact observed attribute, not the first matching URL or parse5's one-based column.
    const source = markup.replace('<item-card>', '<item-card><img alt="🌱" ' + attribute + '>').replaceAll('\n', '\r\n');
    put('src/my-app.html', source);
    card(`static processContent(node: HTMLElement) {
      const image = node.firstElementChild!;
      node.setAttribute('data-seen', ${read}!);
    }`);
    const observed = await run('jit', mode, undefined, true);
    assert.equal(observed.seen, mode === 'read' ? observed.hero : 'absent');
    const prefix = source.slice(0, source.lastIndexOf(attribute)).split('\r\n');
    const location = 'my-app.html:' + prefix.length + ':' + prefix.at(-1).length + ': <img> ';
    await assert.rejects(run('strict', mode, undefined, true), error => {
      assert.match(error.message, /processContent.*before/i);
      assert.ok(error.message.includes(location), error.message);
      return true;
    });
    const disabled = await run('jit', mode, false, true);
    assert.deepEqual(await run('strict', mode, false, true), disabled);
  }
} finally {
  await browser.close();
  rmSync(stage, { recursive: true, force: true });
}
