import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { text } from './lsp.mjs';

// A native property with a real effect, not a component API or an alias.
// Keep the independent expected slices separate from either host's edits.
export function stageBinding({ root, betaRoot }) {
  const ts = path.join(betaRoot, 'src/voyage-card.ts');
  const html = path.join(betaRoot, 'src/voyage-card.html');
  const model = text(ts).replace('  readonly notices', '  disabled = true;\n  readonly notices');
  const implicit = text(html).replace('</article>',
    '  <input id="reserve" disabled.bind>\n  <output id="flag">${disabled}</output>\n</article>');
  const explicit = implicit.replace('disabled.bind', 'disabled.bind="disabled"');
  const relative = file => path.relative(root, file).split(path.sep).join('/');
  const change = (file, source, token) => {
    const start = source.indexOf(token);
    assert.ok(start >= 0 && start === source.lastIndexOf(token));
    return [relative(file), start, start + 'disabled'.length, 'locked'];
  };
  const expected = source => [
    change(ts, model, 'disabled = true'),
    change(html, source, source === implicit ? 'disabled.bind' : 'disabled"'),
    change(html, source, 'disabled}'),
  ].sort();
  const plans = { implicit: expected(implicit), explicit: expected(explicit) };
  writeFileSync(ts, model);
  writeFileSync(html, implicit);
  return { ts, html, model, implicit, explicit, plans };
}

export function checkBinding({ reason, message, edits }, blocked, expected, target) {
  if (!blocked) {
    assert.ok(!reason);
    assert.deepEqual(edits, expected);
    return { edits };
  }
  assert.equal(reason, 'source-not-editable');
  const [file, start, end] = target;
  assert.ok(message.includes(file + '@' + start + '..' + end), message);
  assert.match(message, /implicit binding/i);
  assert.match(message, /explicit value/i);
  assert.deepEqual(edits, []);
  return { reason, message, edits };
}

// Apply only the independently expected, already matched changes to the
// disposable board, after all servers have closed. Never execute arbitrary
// files, offsets or replacement strings returned by a tool.
export async function witnessBinding({ root, betaRoot }, { ts, html, model, implicit, explicit, plans }) {
  const { chromium } = await import('playwright');
  const { bundle, serveBoard } = await import('./board.mjs');
  const browser = await chromium.launch();
  const observe = async disabled => {
    const { page, errors } = await serveBoard(browser, await bundle(betaRoot));
    try {
      assert.equal(await page.locator('#flag').innerText(), 'true');
      const observed = await page.locator('#reserve').isDisabled();
      assert.equal(observed, disabled);
      assert.deepEqual(errors, []);
      return { disabled: observed, model: true };
    } finally { await page.close(); }
  };
  const change = async (name, source, disabled) => {
    writeFileSync(ts, model);
    writeFileSync(html, source);
    for (const [file, start, end, replacement] of [...plans[name]].sort((a, b) => b[1] - a[1])) {
      const absolute = path.join(root, file);
      const current = text(absolute);
      assert.equal(current.slice(start, end), 'disabled');
      writeFileSync(absolute, current.slice(0, start) + replacement + current.slice(end));
    }
    return observe(disabled);
  };
  try {
    return {
      original: await observe(true),
      implicitRename: await change('implicit', implicit, false),
      explicitRename: await change('explicit', explicit, true),
    };
  } finally {
    writeFileSync(ts, model);
    writeFileSync(html, implicit);
    await browser.close();
  }
}
