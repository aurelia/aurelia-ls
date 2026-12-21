import { readFileSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer, SemanticTemplateRenameResult } from '@aurelia-ls/semantic-runtime';
import { linkedRouterReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { server } from './support/entries.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Review = SemanticTemplateRenameResult & { referencesCall: Call; recheckCall: Call; nextCall: Call };
const script = `import Aurelia, { computed as calc, customElement, IObservation, resolve } from 'aurelia';
import template from './app.html';
@customElement({ name: 'ticket-price', template }) export class Quote {
  qty = 2;
  price = 7;
  caption = 'price';
  @calc('price')
  get total() { return this.price * this.qty; }
  increase() { this.price++; }
}
Aurelia.app(Quote).start();`;
const html = '<p>${price}</p><p>${total}</p><button click.trigger="increase()">Change</button>';

test('SDK: review dependency tokens from both origins and recover from an unverified key or captured destination', async () => {
  const app = linkedRouterReviewApp();
  const client = new Client({ name: 'dependency-review', version: '1' });
  const scope = { workspaceRoot: app.root, excludedWorkspaceRoots: ['old'] };
  const request = (filePath: string, offset: number, expectedText = 'price', newName = 'fare') => ({
    name: 'aurelia_rename', arguments: { ...scope, filePath, offset, expectedText, newName },
  });
  const ask = async (call: Call) => {
    expect(call.name).toBe('aurelia_rename');
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { ...reply.structuredContent!.value as SemanticRuntimeAnswer<Review>, text };
  };
  const declaration = request('app.ts', script.indexOf('price ='));
  const interpolation = request('app.html', html.indexOf('price'));
  const dependency = script.indexOf("'price'", script.indexOf('@calc'));
  const onDisk = () => readFileSync(path.join(app.root, 'app.ts'), 'utf8');
  try {
    symlinkSync(realpathSync(path.resolve(import.meta.dirname, '../../semantic-runtime/node_modules/aurelia')),
      path.join(app.root, 'node_modules/aurelia'), 'junction');
    app.save('app.ts', script);
    app.save('app.html', html);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const first = await ask(declaration);
    expect(first.value, first.text).toMatchObject({ status: 'available', editCount: 5 });
    const exact = first.value.edits.find(row => row.editKind === 'computed-dependency');
    expect(exact).toMatchObject({
      oldText: 'price', newText: 'fare', source: { path: 'app.ts', start: dependency + 1, end: dependency + 6 },
    });
    expect(first.value.edits.some(row => row.source?.start === script.indexOf("'price'") + 1)).toBe(false);
    expect((await ask(interpolation)).value.edits).toEqual(first.value.edits);
    expect((await ask(first.value.recheckCall)).value.edits).toEqual(first.value.edits);

    const escaped = script.replace("@calc('price')", "@calc('pr\\x69ce')");
    app.save('app.ts', escaped);
    const stale = await ask(first.value.recheckCall);
    expect(stale.result).toBe('invalid');
    expect(stale.value).not.toHaveProperty('edits');
    expect(stale.value).not.toHaveProperty('referencesCall');
    for (const point of [declaration, interpolation]) {
      const refusal = await ask(point);
      expect(refusal.value, refusal.text).toMatchObject({
        status: 'not-available', editBlocker: 'observation-target-unverified', edits: [], recheckCall: null,
        candidateRows: [{ candidateReason: 'observation-target-unverified', source: { path: 'app.ts', start: dependency } }],
      });
      expect(refusal.value).not.toHaveProperty('packagesCall');
      expect(refusal.text).toContain('which object and path');
      expect(refusal.text).toContain('app.ts@' + dependency);
      const next = refusal.value.referencesCall;
      expect(next.arguments).toEqual({
        ...scope, filePath: path.join(app.root, point.arguments.filePath),
        projectKey: expect.any(String), offset: point.arguments.offset,
      });
      const refs = await ask(next);
      expect(refs).toMatchObject({
        selection: 'exact', coverage: 'open', value: { editBlocker: 'observation-target-unverified',
          rows: expect.arrayContaining([expect.objectContaining({ source: expect.objectContaining({ path: 'app.html' }) })]) },
      });
      expect(refs.value).not.toHaveProperty('edits');
    }
    expect(onDisk()).toBe(escaped);
    const neighbor = await ask(request('app.ts', escaped.indexOf('increase()'), 'increase', 'increment'));
    expect(neighbor.value, neighbor.text).toMatchObject({ status: 'available', editCount: 2 });

    const captured = script.replace("@calc('price')", "@calc('fare')");
    app.save('app.ts', captured);
    const conflict = await ask(declaration);
    expect(conflict.value, conflict.text).toMatchObject({ reason: 'name-conflict', edits: [],
      blockingSource: { path: 'app.ts', start: dependency + 1, end: dependency + 5 } });
    expect(conflict.text).toContain('Blocked at app.ts@' + (dependency + 1));
    expect(onDisk()).toBe(captured);
    app.save('app.ts', script);
    expect((await ask(interpolation)).value.edits).toEqual(first.value.edits);

    const observed = script.replace('  increase()', `  readonly service = resolve(IObservation);
  binding() { this.service.watch(this, 'price', value => void value); }
  increase()`);
    app.save('app.ts', observed);
    const extended = await ask(declaration);
    expect(extended.value, extended.text).toMatchObject({ status: 'available', editCount: 6 });
    expect(extended.value.edits.find(row => row.editKind === 'observation-dependency')).toMatchObject({
      oldText: 'price', newText: 'fare', source: { path: 'app.ts', start: observed.lastIndexOf("'price'") + 1 },
    });
    expect(onDisk()).toBe(observed);
  } finally { await client.close(); app.dispose(); }
}, 120_000);
