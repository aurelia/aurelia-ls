import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer, SemanticTemplateReferenceRow } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { server } from './support/entries.js';

const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'desk-app', template }) export class App {
  selected = 42; opaque: unknown;
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const name = 'aurelia_rename';
type Call = { name: string; arguments: Record<string, unknown> };
interface Evidence {
  readonly candidateCount: number;
  readonly candidateRows: SemanticTemplateReferenceRow[];
  readonly candidateCall: Call | null;
  readonly nextCall: Call | null;
  readonly displayText?: string;
}

test('stdio: unresolved candidates have their own bounded, scope-bound receipts, never edit or reference pages', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'candidate-reader', version: '1' });
  const point = { workspaceRoot: app.root, filePath: 'app.ts', offset: script.indexOf('selected') + 1,
    excludedWorkspaceRoots: ['old'] };
  const proposal = { ...point, newName: 'chosen', expectedText: 'selected' };
  const ask = async (args: object) => {
    const reply = await client.callTool({ name, arguments: { ...args } }) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { ...reply.structuredContent!.value as SemanticRuntimeAnswer<Evidence>, text };
  };
  const markup = (count: number, proven = true) => '\uFEFF<!-- 🎁 -->\r\n'
    + (proven ? '<h1>${selected}</h1>\r\n' : '')
    + '<p>${opaque.selected}</p>\r\n'.repeat(count);
  const drain = async (args: typeof point) => {
    const start = await ask({ ...args, page: { size: 0 } });
    expect(start.page?.returnedRows).toBe(0);
    expect(start.value.candidateCount).toBe(9);
    expect(start.value.candidateRows).toHaveLength(5);
    const call = start.value.candidateCall!;
    expect(call).toMatchObject({ name, arguments: {
      ...args, filePath: path.join(app.root, 'app.ts'), projectKey: expect.any(String),
      view: 'candidates', page: { cursor: expect.any(String) },
    } });
    expect(start.text).toContain(JSON.stringify(call));
    expect.soft(start.text + start.summary + start.value.displayText).not.toContain('candidateRows preserves every');
    const all = [...start.value.candidateRows];
    const tail = await ask(call.arguments);
    expect(tail).toMatchObject({ result: 'answered', coverage: 'open', page: { totalRows: 9, returnedRows: 4 },
      value: { view: 'candidates', candidateCount: 9, nextCall: null } });
    expect(tail.value).not.toHaveProperty('edits');
    expect(tail.value).not.toHaveProperty('recheckCall');
    expect(tail.text).toMatch(/not (verified )?references/i);
    all.push(...tail.value.candidateRows);
    expect(all.map(r => [r.source?.path, r.source?.start, r.source?.end, r.name, r.candidateReason])).toEqual(
      [...markup(9).matchAll(/opaque\.(selected)/g)].map(m => {
        const offset = m.index + 'opaque.'.length;
        return ['app.html', offset, offset + 8, 'selected', expect.any(String)];
      }));
    for (const [index, row] of all.entries()) {
      const expected = 'app.html@' + row.source!.start + '..' + row.source!.end;
      expect((index < 5 ? start : tail).text).toContain(expected);
      expect((index < 5 ? tail : start).text).not.toContain(expected);
    }
    return start.value;
  };
  try {
    app.save('app.ts', script);
    app.save('app.html', markup(9));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const refusal = await drain(proposal);
    expect(refusal).toMatchObject({ status: 'not-available', edits: [], nextCall: null, recheckCall: null });
    const refs = await drain(point);
    const candidate = refusal.candidateCall!.arguments;
    for (const change of [{ view: undefined }, { newName: 'somethingElse' }, { excludedWorkspaceRoots: [] },
      { newName: undefined, expectedText: undefined }, { page: refs.nextCall!.arguments.page }]) {
      const invalid = await ask({ ...candidate, ...change });
      expect(invalid.result).toBe('invalid');
      expect(invalid.value).not.toHaveProperty('edits');
      expect(invalid.value).not.toHaveProperty('candidateRows');
    }
    const zero = await ask({ ...point, view: 'candidates', page: { size: 0 } });
    expect(zero.page).toMatchObject({ totalRows: 9, returnedRows: 0 });
    const resume = await ask(zero.value.nextCall!.arguments);
    expect(resume.value.candidateRows).toEqual(refs.candidateRows);
    app.save('app.html', markup(9, false));
    expect((await ask(candidate)).result).toBe('invalid');
    const noProven = await ask(point);
    expect(noProven).toMatchObject({ page: { totalRows: 0 }, value: {
      candidateCount: 9, nextCall: null, candidateCall: { name },
    } });
    for (const count of [6, 5, 1, 0]) {
      app.save('app.html', markup(count));
      const response = await ask(proposal);
      expect(response.value.candidateCount).toBe(count);
      expect(response.value.candidateRows.length).toBe(Math.min(count, 5));
      expect(!!response.value.candidateCall).toBe(count > 5);
      expect(response.value).toMatchObject(count ? { edits: [], recheckCall: null }
        : { status: 'available', editCount: 2, recheckCall: { name } });
    }
  } finally { await client.close(); app.dispose(); }
}, 180_000);
