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
import { createAotAssuranceAdapter } from '../out/aot-adapter.js';
import { assertAotBuildEvidence } from '../out/evidence.js';
import { frameworkEsmAliases, frameworkPackages } from '../out/framework-esm.js';
import { StaticBuildServer } from '../out/server.js';

async function stage(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'aot-operands-'));
  const file = name => resolve(root, 'src', name);
  const write = (name, text) => writeFile(file(name), text);
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(file('.'));
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true,
      paths: {
        aurelia: [resolve(frameworkPackages, 'aurelia/dist/types/index.d.ts')],
        '@aurelia/*': [resolve(frameworkPackages, '*/dist/types/index.d.ts')],
      },
    },
    include: ['src'],
  }));
  await writeFile(resolve(root, 'index.html'), '<!doctype html><board-app></board-app><script type="module" src="/src/main.ts"></script>');
  await write('main.ts', `import Aurelia from 'aurelia'; import {BoardApp} from './board-app';
const app = Aurelia.app(BoardApp); await app.start();
window.update = () => { app.root.controller.viewModel.text = 'Changed'; };
window.ready = true;`);
  const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
  async function deliver(mode, { alias, edit, plugin, runtimeConfiguration = 'require-replaceable' } = {}) {
    const semantic = new SemanticAotArtifactProvider();
    let receipt;
    const preset = mode === 'jit' ? official({ ...conventions, useDev: false }) : aureliaAot({
      conventions, runtimeConfiguration,
      provider: { async openBuild(input) {
        const session = await semantic.openBuild(input);
        await edit?.(session);
        return session;
      } },
      receipt: { onReceipt(value) { receipt = value; } },
    });
    try {
      await build({
        root, configFile: false, mode: 'production', logLevel: 'silent', plugins: [preset, plugin],
        resolve: { alias: { ...frameworkEsmAliases(), ...alias } }, build: { minify: true, sourcemap: true },
      });
    } catch (error) {
      assert.equal(receipt, undefined);
      assert.equal(semantic.evidence(), null);
      throw error;
    }
    if (mode === 'strict') {
      assert.equal(semantic.evidence().compilation.fallbackScope, 'none');
      assert.ok(receipt.artifacts.some(entry => entry.definitionName === 'board-app'));
    }
    const server = new StaticBuildServer(resolve(root, 'dist'));
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(await server.start());
      await page.waitForFunction(() => window.ready, null, { timeout: 5000 });
      const read = () => page.evaluate(() => {
        const board = document.querySelector('board-app');
        const shadow = board.querySelector('demo-badge')?.shadowRoot;
        return { light: board.textContent, shadow: shadow?.textContent ?? null, keys: window.keys ?? null };
      });
      const initial = await read();
      await page.evaluate(async () => {
        window.update();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.deepEqual(errors, []);
      return { initial, updated: await read() };
    } finally {
      await page.close();
      await server.close();
    }
  }
  async function both(expected) {
    for (const mode of ['jit', 'strict']) assert.deepEqual(await deliver(mode), expected, mode);
  }
  return { root, browser, write, file, deliver, both };
}

const board = (imports, template, dependencies = '[Badge]') => `import {customElement} from 'aurelia';
${imports}
@customElement({name:'board-app',template:'${template}',dependencies:${dependencies}})
export class BoardApp { text='App'; }`;
const app = board("import {Badge} from './stamp';", '<demo-badge caption.bind="text"></demo-badge>');
const badge = (bindables, options = '') => `export class Badge {
  static $au={type:'custom-element',name:'demo-badge',template:'<p>\${caption}</p>',bindables:${bindables}${options}};
  caption='Default'; other='';
  attached(){window.keys=Object.keys(this.$controller.definition.bindables)}
}`;
function expected(keys, live, shadow = false) {
  const view = text => ({ keys, light: shadow ? '' : text, shadow: shadow ? text : null });
  return { initial: view(live ? 'App' : 'Default'), updated: view(live ? 'Changed' : 'Default') };
}

test('imported bindables require the selected source through load and output, not just watch membership', async t => {
  const { write, file, deliver, both } = await stage(t);
  const before = "export const names=['caption'];";
  const after = "export const names=['other'];";
  await write('board-app.ts', app);
  await write('stamp.ts', "import {names} from './ids';" + badge('names'));
  await write('ids.ts', before);
  await write('other.ts', after);
  await both(expected(['caption'], true));
  const alias = { './ids': file('other.ts') };
  assert.deepEqual(await deliver('jit', { alias }), expected(['other'], false));
  await assert.rejects(deliver('strict', { alias }), /Cannot verify resource '\.\/ids'.*stamp\.ts.*ids\.ts.*other\.ts/);
  await assert.rejects(deliver('strict', { edit(session) {
    assert.equal(session.ownsSource({ sourcePath: file('ids.ts') }), true);
    return write('ids.ts', after);
  } }), /ids\.ts.*differs from the admitted AOT build input/);
  await both(expected(['other'], false));
  await assert.rejects(deliver('strict', { plugin: {
    name: 'revert-after-transform', renderStart: () => write('ids.ts', before),
  } }), /ids\.ts.*changed during compilation/);
  await write('ids.js', after);
  assert.deepEqual(await deliver('jit'), expected(['other'], false));
  await assert.rejects(deliver('strict'), /Cannot verify resource '\.\/ids'.*ids\.ts.*ids\.js/);
  await rm(file('ids.js'));
  await both(expected(['caption'], true));
});

test('array writes update dependency selection and live props; unresolved replacements never authorize a negative lookup', async t => {
  const { write, deliver, both } = await stage(t);
  await write('stamp.ts', badge("['caption']") + `
export class Other { static $au={type:'custom-element',name:'alt-badge',template:'<p>Other</p>'}; }`);
  const dependency = writeStatement => board(`import {Badge,Other} from './stamp';
const list=[Other]; const alias=list; ${writeStatement}`,
    '<demo-badge caption.bind="text"></demo-badge><alt-badge></alt-badge>', 'list');
  await write('board-app.ts', dependency('alias[0] = Badge;'));
  await both(expected(['caption'], true));
  await write('board-app.ts', dependency('if(window.document) alias[0] = Badge;'));
  assert.deepEqual(await deliver('jit'), expected(['caption'], true));
  await assert.rejects(deliver('strict'), /possible (?:array )?write/i);
  await write('board-app.ts', app);
  await write('stamp.ts', "const keys=['caption']; keys[0]='other';" + badge('keys'));
  await both(expected(['other'], false));
  await write('stamp.ts', "const keys=['caption']; if(window.document) keys[0]='other';" + badge('keys'));
  assert.deepEqual(await deliver('jit'), expected(['other'], false));
  await assert.rejects(deliver('strict'), /possible array write|Bindable array entry/i);
});

test('do not freeze a static header before its authored writes; inspect controller keys and native shadow ownership', async t => {
  const { write, deliver, both } = await stage(t);
  await write('board-app.ts', app);
  const light = badge("['caption']", ',shadowOptions:null');
  await write('stamp.ts', badge("['caption']", ",shadowOptions:{mode:'open'}")
    + "const unrelated = ['a']; unrelated[0]='b';");
  await both(expected(['caption'], true, true));
  for (const [edit, view] of [
    ["Badge.$au.shadowOptions={mode:'open'};", expected(['caption'], true, true)],
    ["const meta=Badge.$au; meta.bindables=['other'];", expected(['other'], false)],
    ["const keys=Badge.$au.bindables; keys.splice(0,1,'other');", expected(['other'], false)],
    ["Badge.$au.bindables[0]='other';", expected(['other'], false)],
  ]) {
    await write('stamp.ts', light + edit);
    assert.deepEqual(await deliver('jit'), view, edit);
    await assert.rejects(deliver('strict'), /stamp\.ts:\d+:\d+.*Badge\.\$au.*initializer/);
  }
});

test('an aliased template still needs an independent text input when the app reads the markup', async t => {
  const { write, deliver, both } = await stage(t);
  const template = '<p>Dispatch: ${text}</p>';
  await write('card.html', template);
  const source = `import {customElement} from 'aurelia';
import view from './card.html';
const template = view;
@customElement({name:'board-app', template})
export class BoardApp {
  text='App';
  attached() { window.keys = [typeof template, template.slice(0, 3)]; }
}`;
  const view = text => ({ light: 'Dispatch: ' + text, shadow: null, keys: ['string', '<p>'] });
  const result = { initial: view('App'), updated: view('Changed') };
  await write('board-app.ts', source);
  assert.deepEqual(await deliver('jit'), result);
  await assert.rejects(deliver('strict'), /board-app\.ts:\d+:\d+.*DOM template.*\?raw/);
  await write('board-app.ts', "import raw from './card.html?raw';\n"
    + source.replace('typeof template, template.slice', 'typeof raw, raw.slice'));
  await both(result);
});

test('first use captures class metadata as well as $au, including writes reached through a different module', async t => {
  const { write, deliver, both } = await stage(t);
  await write('board-app.ts', "import './setup';\n" + app);
  const control = "import { Badge as Type } from './stamp'; Type.unrelated={mode:'open'};";
  const typed = badge("['other']");
  const merged = expected(['other', 'caption'], true);
  await write('stamp.ts', typed.replace('class Badge {', "class Badge { static bindables=['caption'];"));
  await write('setup.ts', control);
  await both(merged);

  // The same declared keys at first use do not imply the same keys when
  // a strict build materializes the definition immediately after the class.
  await write('stamp.ts', typed + "Badge.bindables=['caption'];");
  assert.deepEqual(await deliver('jit'), merged);
  await assert.rejects(deliver('strict'), /stamp\.ts:\d+:\d+.*Badge\.\$au/);

  await write('stamp.ts', badge("['caption']"));
  await write('install.ts', "export function install(meta){ meta.shadowOptions={mode:'open'}; }");
  for (const edit of [
    "Type.shadowOptions={mode:'open'};",
    "import {install} from './install'; install(Type.$au);",
  ]) {
    await write('setup.ts', "import {Badge as Type} from './stamp'; " + edit);
    assert.deepEqual(await deliver('jit'), expected(['caption'], true, true), edit);
    await assert.rejects(deliver('strict'), /(?:install|setup)\.ts:\d+:\d+.*Badge\.\$au/);
  }

  await write('setup.ts', control);
  for (const edit of [
    "const property='bindables'; Badge.$au[property][0]='other';",
    "let target=Badge.$au.bindables; target[0]='other'; target=[];",
  ]) {
    await write('stamp.ts', badge("['caption']") + edit);
    assert.deepEqual(await deliver('jit'), expected(['other'], false), edit);
    await assert.rejects(deliver('strict'), /stamp\.ts:\d+:\d+.*Badge\.\$au/);
  }

  await write('ids.ts', "export const keys=['other']; keys[0]='caption';");
  await write('stamp.ts', "import {keys} from './ids';" + badge('keys'));
  await both(expected(['caption'], true));
});

test('a host hook can change first use through the class, its header or a shared list, but not a fresh list', async t => {
  const { root, write, deliver, both } = await stage(t);
  // The host supplies these implementations outside the admitted program.
  await writeFile(resolve(root, 'index.html'), `<!doctype html><board-app></board-app>
    <script>
      window.patch = meta => meta.shadowOptions = {mode:'open'};
      window.patchNested = options => window.patch(options.meta);
      window.swap = list => list[0] = 'other';
    </script><script type="module" src="/src/main.ts"></script>`);
  await write('board-app.ts', app);
  const base = badge("['caption']");
  const shadow = expected(['caption'], true, true);
  for (const [hook, view] of [
    ['window.patch(Badge);', shadow],
    ['window.patch(Badge.$au);', shadow],
    ['if (window.patch) window.patch(Badge.$au);', shadow],
    ['window.patch && window.patchNested({meta:Badge.$au});', shadow],
    ['window.patchNested({meta:Badge.$au});', shadow],
    ['const options={...Badge.$au}; window.swap(options.bindables);', expected(['other'], false)],
  ]) {
    await write('stamp.ts', base + hook);
    assert.deepEqual(await deliver('jit'), view, hook);
    await assert.rejects(deliver('strict'), /stamp\.ts:\d+:\d+.*Badge\.\$au.*effects are unknown/i);
  }
  await write('stamp.ts', "import {CustomElement} from 'aurelia';" + base + `
    window.patch({}); window.swap([...Badge.$au.bindables]);
    console.log(Badge); CustomElement.getDefinition(Badge);`);
  await both(expected(['caption'], true));

  // Passing the actual class to Aurelia is not an opaque user call.
  await write('board-app.ts', board('', '<demo-badge caption.bind="text"></demo-badge>', '[]'));
  await write('main.ts', `import Aurelia from 'aurelia'; import {BoardApp} from './board-app'; import {Badge} from './stamp';
const app = Aurelia.register(Badge).app(BoardApp); await app.start();
window.update = () => { app.root.controller.viewModel.text = 'Changed'; };
window.ready = true;`);
  await both(expected(['caption'], true));
});

test('a static metadata key must select the same binding and honor the module the browser receives', async t => {
  const { write, file, deliver, both } = await stage(t);
  await write('board-app.ts', app);
  await write('ids.ts', "export const names=['caption'];");
  await write('other.ts', "export const names=['other'];");
  const alias = { './ids': file('other.ts') };
  const fromIds = "import {names} from './ids'; const field='bindables';";
  const usingStatic = key => badge('[]').replace('class Badge {', `class Badge { static ${key}=names;`);
  const live = expected(['caption'], true);
  const alternate = expected(['other'], false);
  for (const body of [
    usingStatic("'bindables'"),
    usingStatic("['bindables']"),
    usingStatic('[field]'),
    badge('names').replace('static $au=', "static ['$au']="),
  ]) {
    await write('stamp.ts', fromIds + body);
    // Both builds can expose the same controller keys but route a binding
    // differently. Check delivery before and after the parent's update.
    await both(live);
    assert.deepEqual(await deliver('jit', { alias }), alternate);
    await assert.rejects(deliver('strict', { alias }), /Cannot verify resource '\.\/ids'.*stamp\.ts.*ids\.ts.*other\.ts/);
  }

  // The barrel and the class still resolve to their expected files.
  // Redirecting only the inner producer must not leave the old key compiled.
  for (const [imports, names, forward] of [
    ["import {names} from './barrel';", 'names', "export {names} from './ids';"],
    ["import * as ids from './barrel';", 'ids.names', "export * from './ids';"],
  ]) {
    await write('stamp.ts', imports + badge(names));
    await write('barrel.ts', forward);
    assert.deepEqual(await deliver('jit', { alias }), alternate);
    await assert.rejects(deliver('strict', { alias }), /Cannot verify forwarded resource binding.*barrel\.ts/);
  }

  // A local initializer retains both import edges and can be verified.
  await write('barrel.ts', "import {names as keys} from './ids'; export const names=keys;");
  await write('stamp.ts', "import * as ids from './barrel';" + badge('ids.names'));
  await both(live);
  assert.deepEqual(await deliver('jit', { alias }), alternate);
  await assert.rejects(deliver('strict', { alias }), /Cannot verify resource '\.\/ids'.*barrel\.ts.*ids\.ts.*other\.ts/);

  await write('stamp.ts', "import * as ids from './ids';" + badge('ids.names'));
  await both(live);
  await assert.rejects(deliver('strict', { alias }), /Cannot verify resource '\.\/ids'.*stamp\.ts.*ids\.ts.*other\.ts/);

  // A scalar loses its array identity. The value in the authored array
  // still came from the selected producer, not from this consumer.
  await write('ids.ts', "export const names='caption';");
  await write('other.ts', "export const names='other';");
  await write('barrel.ts', "export {names} from './ids';");
  await write('stamp.ts', "import * as ids from './barrel';" + badge('[ids.names]'));
  assert.deepEqual(await deliver('jit', { alias }), alternate);
  await assert.rejects(deliver('strict', { alias }), /Cannot verify forwarded resource binding.*barrel\.ts/);
  await write('barrel.ts', "import {names as keys} from './ids'; export const names=keys;");
  await both(live);
  await assert.rejects(deliver('strict', { alias }), /Cannot verify resource '\.\/ids'.*barrel\.ts.*ids\.ts.*other\.ts/);
});

test('a second import resolved by Vite cannot read the compiled template as a string through an alias', async t => {
  const { write, file, deliver } = await stage(t);
  // Keep the ordinary runtime. A separate refusal to remove the runtime
  // compiler would otherwise mask what the compiled bridge actually exports.
  const options = { alias: { '@views': file('.').replaceAll('\\', '/') }, runtimeConfiguration: 'preserve' };
  await write('card.html', '<p>${text}</p>');
  const source = `import {customElement} from 'aurelia';
import template from './card.html';
import body from '@views/card.html';
@customElement({name:'board-app', template})
export class BoardApp { text='App'; attached(){ window.keys = [typeof body]; } }`;
  await write('board-app.ts', source);
  const result = expected(['string'], true);
  assert.deepEqual(await deliver('jit', options), result);
  await assert.rejects(deliver('strict', options), /board-app\.ts.*card\.html.*\?raw/);
  await write('board-app.ts', source.replace('@views/card.html', '@views/card.html?raw'));
  assert.deepEqual(await deliver('jit', options), result);
  assert.deepEqual(await deliver('strict', options), result);
});

test('a late write to inherited bindables matters only up to the nearest owning constructor', async t => {
  const { write, deliver, both } = await stage(t);
  await write('board-app.ts', app);
  const inherited = (name, override = '') => `class Base {static bindables=['${name}'];}
export class Badge extends Base {
  ${override}
  static $au={type:'custom-element',name:'demo-badge',template:'<p>\${caption}</p>'};
  caption='Default'; other='';
  attached(){window.keys=Object.keys(this.$controller.definition.bindables)}
}`;
  const live = expected(['caption'], true);
  await write('stamp.ts', inherited('caption'));
  await both(live);
  for (const edit of ["Base.bindables=['caption'];", "Base.bindables[0]='caption';"]) {
    await write('stamp.ts', inherited('other') + edit);
    assert.deepEqual(await deliver('jit'), live);
    await assert.rejects(deliver('strict'), /stamp\.ts:\d+:\d+.*Badge\.\$au/);
  }
  await write('stamp.ts', inherited('other', "static bindables=['other'];") + "Base.bindables=['caption'];");
  await both(expected(['other'], false));
});

test('a shorthand re-export is a real string consumer, unlike an erased type export', async t => {
  const { write, deliver, both } = await stage(t);
  await write('card.html', '<p>${text}</p>');
  const source = `import {customElement} from 'aurelia';
import template from './card.html';
@customElement({name:'board-app', template})
export class BoardApp { text='App'; }`;
  const result = expected(['string'], true);
  for (const [exported, extra] of [['template', ''], ['body', 'const body=template;']]) {
    await write('main.ts', `import Aurelia from 'aurelia'; import {BoardApp,${exported} as text} from './board-app';
const app = Aurelia.app(BoardApp); await app.start();
window.keys = [typeof text]; window.update = () => { app.root.controller.viewModel.text = 'Changed'; };
window.ready = true;`);
    await write('board-app.ts', `${source}\n${extra} export {${exported}};`);
    assert.deepEqual(await deliver('jit'), result);
    await assert.rejects(deliver('strict'), /board-app\.ts:\d+:\d+.*DOM template.*\?raw/);
  }
  await write('board-app.ts', source + "\nexport type {template}; import body from './card.html?raw'; export {body};");
  await both(result);
});

test('the restore control changes the consumed definition, not an inert field of a rendered patch', async t => {
  const { root, file, write, browser } = await stage(t);
  await write('board-app.ts', board('', '<p>${text}</p>', '[]'));
  async function run(falsifier) {
    const adapter = createAotAssuranceAdapter({ sourceRoot: file('.'), compilationMode: 'strict', falsifier });
    const result = await build({
      root, configFile: false, mode: 'production', logLevel: 'silent', resolve: { alias: frameworkEsmAliases() },
      plugins: [adapter.plugins, {
        name: 'observe-applied-header',
        enforce: 'post',
        transform(code, id) {
          if (!id.endsWith(':virtual:aurelia-aot/runtime')) return;
          // Read the same header the framework actually receives. Do not write to it.
          return code.replace('return Type;', 'window.applied = definition.needsCompile; return Type;');
        },
      }],
      build: { minify: true, sourcemap: true },
    });
    const evidence = await adapter.readEvidence(result.output.flatMap(output => output.type === 'chunk'
      ? Object.entries(output.modules).map(([moduleId, detail]) => ({ moduleId, renderedLength: detail.renderedLength }))
      : []));
    assertAotBuildEvidence(evidence);
    assert.equal(evidence.artifacts.length, 1);
    const server = new StaticBuildServer(resolve(root, 'dist'));
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(await server.start());
      const state = await page.evaluate(() => ({
        applied: window.applied, ready: Boolean(window.ready), text: document.querySelector('board-app').textContent,
      }));
      return { evidence, state, errors };
    } finally {
      await page.close();
      await server.close();
    }
  }
  const before = await run();
  assert.deepEqual(before.state, { applied: false, ready: true, text: 'App' });
  assert.equal(before.evidence.intervention, undefined);
  assert.deepEqual(before.errors, []);
  const negative = await run('restore-needs-compile');
  const { mode, changes } = negative.evidence.intervention;
  assert.equal(mode, 'restore-needs-compile');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].role, 'application');
  assert.notEqual(changes[0].beforeSha256, changes[0].afterSha256);
  assert.equal(negative.state.applied, true);
  assert.equal(negative.state.ready, false);
  assert.match(negative.errors.join('\n'), /refused runtime compilation for "board-app"/);
  const restored = await run();
  assert.deepEqual(restored.state, before.state);
  assert.deepEqual(restored.errors, []);
  assert.equal(restored.evidence.intervention, undefined);
});
