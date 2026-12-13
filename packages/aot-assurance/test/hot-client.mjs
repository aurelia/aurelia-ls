/* global document, CustomEvent */
// Real browser nodes, synthetic lifecycle and transport. check-development.mjs covers the installed app.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { appendHotClient } from '../../aot-vite/out/hot-client.js';

test('hot text updates require both original sequences and validate all fields before writing', async () => {
  const fields = ['a', 'b'].map(id => ({ id, tag: 'p', text: id }));
  const proof = { key: 'root', signature: 'server-only', revision: 'v1', fields };
  assert.equal(appendHotClient('untouched', undefined), 'untouched');
  const code = appendHotClient('', proof).replaceAll('import.meta.hot', 'channel');
  assert.ok(!code.includes(proof.signature));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const results = await page.evaluate(({ code, fields }) => {
      const install = new Function('template', 'channel', 'location', code);
      function run(mode) {
        const template = document.createElement('template');
        for (const { id, tag, text } of fields) {
          const el = document.createElement(tag);
          el.id = id;
          el.append(text);
          template.content.append(el);
        }
        const host = document.createElement('main');
        host.append(template.content.cloneNode(true));
        document.body.replaceChildren(host);
        const controller = {
          host, nodes: { childNodes: Array.from(host.childNodes) }, isActive: true,
          definition: { template, needsCompile: false },
        };
        controller.viewModel = { $controller: controller };
        const app = { root: { host, controller }, isRunning: true };
        const emit = name => host.dispatchEvent(new CustomEvent(name, { detail: app, bubbles: true }));
        let receive, dispose, prune, reloads = 0;
        const channel = {
          on(_, cb) { receive = cb; }, off(_, cb) { if (cb === receive) receive = null; },
          dispose(cb) { dispose = cb; }, prune(cb) { prune = cb; },
        };
        install(template, channel, { reload() { reloads++; } });
        if (mode !== 'missing') emit('au-started');
        const update = { key: 'root', from: 'v1', to: 'v2', fields: fields.map(f => ({ ...f, text: '<em>' })) };
        if (mode === 'stale') update.from = 'old';
        if (mode === 'shape') update.fields[1].tag = 'h1';
        if (mode === 'drift') host.lastChild.firstChild.replaceWith('b');
        if (mode === 'duplicate') document.body.append(host.lastChild.cloneNode(true));
        if (mode === 'cache') template.content.lastChild.firstChild.replaceWith('b');
        if (mode === 'owner') controller.nodes.childNodes.pop();
        if (mode === 'stopped') emit('au-stopped');
        if (mode === 'inactive') controller.isActive = false;
        if (mode === 'detached') host.remove();
        if (mode === 'dispose') dispose();
        if (mode === 'prune') prune();
        receive?.(update);
        const state = [reloads, receive != null, host.textContent, template.content.textContent, host.querySelector('em') == null];
        dispose();
        return state;
      }
      return Object.fromEntries(['ok', 'missing', 'stale', 'shape', 'drift', 'duplicate', 'cache', 'owner',
        'stopped', 'inactive', 'detached', 'dispose', 'prune'].map(mode => [mode, run(mode)]));
    }, { code, fields });
    assert.deepEqual(results.ok, [0, true, '<em><em>', '<em><em>', true]);
    for (const [mode, actual] of Object.entries(results)) {
      if (mode === 'ok') continue;
      assert.deepEqual(actual, [mode === 'dispose' || mode === 'prune' ? 0 : 1, false, 'ab', 'ab', true], mode);
    }
  } finally {
    await browser.close();
  }
});
