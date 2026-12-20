import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer, SemanticTemplateRenameResult } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { cli, server } from './support/entries.js';

const model = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'blue-box', template: 'B' }) export class Blue {}
@customElement({ name: 'red-box', template: 'R' }) export class Red {}
@customElement({ name: 'desk-app', template, dependencies: [Blue, Red] })
export class Desk {
  disabled = true;
  ticket = 418;
  send(data: { ticket: number }) { return data.ticket; }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();`;
const markup = [
  '\uFEFF<!-- 🎁 -->', '<blue-box></blue-box>', '<red-box></red-box>',
  '<button disabled.bind click.trigger="send({ticket})">${ticket} ${disabled}</button>',
].join('\r\n');

test('a same-width receiver change can invalidate a reviewed rename without adding a diagnostic', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'discount-rename', version: '1' });
  const script = `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
import template from './app.html';
class Quote { [key: string]: number | undefined; price = 42; }
class Ticket { discount = 8; }
@customElement({name:'checkout-box', template}) export class App { item = new Quote(); peer = new Ticket(); }
new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`;
  const safe = "<span>${item.price}</span><span>${peer['discount'] ?? 0}</span>";
  const unsafe = safe.replace('peer', 'item');
  type Call = { name: string; arguments: Record<string, unknown> };
  async function ask(input: Call) {
    const result = await client.callTool(input) as CallToolResult;
    expect(result.isError).not.toBe(true);
    return result.structuredContent!.value as SemanticRuntimeAnswer<SemanticTemplateRenameResult & { recheckCall: Call }>;
  }
  const request = (filePath: string) => ({ name: 'aurelia_rename', arguments: {
    workspaceRoot: app.root, filePath, expectedText: 'price', newName: 'discount',
    offset: (filePath === 'app.ts' ? script : safe).indexOf('price'),
  } });
  try {
    app.save('app.ts', script);
    app.save('app.html', safe);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const plan = (await ask(request('app.ts'))).value;
    const edits = [['app.html', safe], ['app.ts', script]].map(([file, text]) => ({
      source: { path: file, start: text.indexOf('price'), end: text.indexOf('price') + 'price'.length },
      oldText: 'price', newText: 'discount',
    }));
    expect(plan).toMatchObject({ status: 'available', edits });

    // Applying the same edits now changes the untouched fallback from 0 to 42.
    // Even the complete diagnostic report can be clean: the index signature permits this lookup.
    app.save('app.html', unsafe);
    const checked = await client.callTool({ name: 'aurelia_check', arguments: { workspaceRoot: app.root } }) as CallToolResult;
    expect(checked.structuredContent!.value).toMatchObject({
      result: 'answered', coverage: 'complete', value: { templateScope: { representation: 'represented' }, rows: [] },
    });
    expect((await ask(plan.recheckCall)).result).toBe('invalid');
    for (const file of ['app.html', 'app.ts']) {
      expect((await ask(request(file))).value).toMatchObject({
        status: 'not-available', reason: 'name-conflict', edits: [], recheckCall: null,
      });
    }
    expect(readFileSync(path.join(app.root, 'app.html'), 'utf8')).toBe(unsafe);
    app.save('app.html', safe);
    expect((await ask(request('app.html'))).value).toMatchObject({ status: 'available', edits });
  } finally { await client.close(); app.dispose(); }
}, 60_000);

test('CLI refuses a missing target name or payload key on both origins, but preserves an explicit key', () => {
  const app = routerReviewApp();
  const run = (html: string) => {
    app.save('app.html', html);
    const requests = ['disabled', 'ticket'].flatMap(expectedText =>
      ['app.ts', 'app.html'].map(filePath => ({
        name: 'rename', arguments: {
          filePath, expectedText, newName: expectedText + 'Now',
          offset: filePath === 'app.ts' ? model.indexOf(expectedText + ' =') : html.lastIndexOf(expectedText),
        },
      })));
    return execFileSync(process.execPath, [cli, '--jsonl'], {
      cwd: app.root, input: requests.map(q => JSON.stringify(q) + '\n').join(''), encoding: 'utf8', windowsHide: true,
    }).trimEnd().split(/\r?\n/).map(line => JSON.parse(line).value as SemanticRuntimeAnswer<SemanticTemplateRenameResult>);
  };
  try {
    app.save('app.ts', model);
    const blocked = run(markup);
    expect(blocked).toHaveLength(4);
    for (const [index, response] of blocked.entries()) {
      expect(response.value).toMatchObject({ status: 'not-available', reason: 'source-not-editable', edits: [], recheckCall: null });
      expect(response.summary).toMatch(index < 2 ? /implicit.*app\.html/i : /shorthand.*app\.html/i);
    }
    const explicit = markup.replace('disabled.bind', 'disabled.bind="disabled"').replace('{ticket}', '{ticket: ticket}');
    const available = run(explicit);
    expect(available).toHaveLength(4);
    for (const [index, response] of available.entries()) {
      const field = index < 2 ? 'disabled' : 'ticket';
      expect(response.value.status).toBe('available');
      const edits = response.value.edits.map(e => [e.source?.path, e.source?.start, e.source?.end, e.oldText, e.newText]);
      const value = index < 2 ? explicit.indexOf('disabled"') : explicit.indexOf('ticket}');
      expect(edits).toEqual([
        ['app.html', value, value + field.length, field, field + 'Now'],
        ['app.html', explicit.lastIndexOf(field), explicit.lastIndexOf(field) + field.length, field, field + 'Now'],
        ['app.ts', model.indexOf(field + ' ='), model.indexOf(field + ' =') + field.length, field, field + 'Now'],
      ]);
    }
  } finally { app.dispose(); }
}, 120_000);

test('SDK refuses resource capture; applying only a reviewed safe family keeps the other tag on Red', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'rename-guard', version: '1' });
  type Call = { name: string; arguments: Record<string, unknown> };
  const ask = async (call: Call) => {
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as SemanticRuntimeAnswer<SemanticTemplateRenameResult & { recheckCall: Call }> };
  };
  const request = (newName: string) => ({ name: 'aurelia_rename', arguments: {
    workspaceRoot: app.root, filePath: 'app.html', offset: markup.indexOf('blue-box') + 1, newName, expectedText: 'blue-box',
  } });
  const owner = async (source: string, tag: string) =>
    (await ask({ name: 'aurelia_explain', arguments: {
      workspaceRoot: app.root, filePath: 'app.html', offset: source.indexOf(tag) + 1,
    } })).value;
  try {
    app.save('app.ts', model);
    app.save('app.html', markup);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    for (const name of ['red-box', 'button']) {
      const result = await ask(request(name));
      expect(result.value).toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [], recheckCall: null });
      expect(result.text).toContain('No edit plan.');
      expect(result.text).not.toContain('Proposed edits');
    }
    const safe = request('amber-box');
    const review = (await ask(safe)).value.recheckCall;
    app.save('app.html', markup + '\r\n<amber-box></amber-box>');
    expect((await ask(review)).result).toBe('invalid');
    expect((await ask(safe)).value).toMatchObject({ status: 'not-available', edits: [], recheckCall: null });
    app.save('app.html', markup);
    const accepted = await ask((await ask(safe)).value.recheckCall);
    expect(accepted.value).toMatchObject({ status: 'available', partial: false, editCount: 3 });
    const files = new Map([['app.html', markup], ['app.ts', model]]);
    for (const edit of [...accepted.value.edits].sort((a, b) => b.source!.start! - a.source!.start!)) {
      const { path: file, start, end } = edit.source!;
      const body = files.get(file!)!;
      expect(body.slice(start!, end!)).toBe('blue-box');
      expect(edit.oldText).toBe('blue-box');
      expect(edit.newText).toBe('amber-box');
      files.set(file!, body.slice(0, start!) + edit.newText + body.slice(end!));
    }
    for (const [file, text] of files) {
      const original = readFileSync(path.join(app.root, file), 'utf8');
      expect(text).toBe(original.replaceAll('blue-box', 'amber-box'));
      app.save(file, text);
    }
    const updated = files.get('app.html')!;
    expect(await owner(updated, 'amber-box')).toMatchObject({ selectedDefinition: { targetName: 'Blue' } });
    expect(await owner(updated, 'red-box')).toMatchObject({ selectedDefinition: { targetName: 'Red' } });
    expect((await ask(review)).result).toBe('invalid');
  } finally { await client.close(); app.dispose(); }
}, 120_000);
