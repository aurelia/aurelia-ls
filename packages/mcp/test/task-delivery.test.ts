import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { cli, server } from './support/entries.js';

const root = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/', import.meta.url));
const position = { filePath: 'src/product-card.ts', line: 9, character: 45 };
const rename = { name: 'aurelia_rename', arguments: { ...position, newName: 'headlineText' } };

async function ask(client: Client, name: string, args: Record<string, unknown>, error = false) {
  const result = await client.callTool({ name, arguments: args }) as CallToolResult;
  const text = result.content.map(part => part.type === 'text' ? part.text : '').join('\n').trimEnd();
  expect(!!result.isError, text).toBe(error);
  return { text, data: result.structuredContent! };
}

async function withCli(cwd: string, run: (invoke: (request: object) => Promise<Record<string, unknown>>) => Promise<void>) {
  const child = spawn(process.execPath, [cli, '--jsonl'], { cwd });
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const invoke = async (request: object) => {
    child.stdin.write(JSON.stringify(request) + '\n');
    const line = await lines.next();
    expect(line.done).toBe(false);
    return JSON.parse(line.value as string) as Record<string, unknown>;
  };
  try {
    await run(invoke);
  } finally {
    child.stdin.end();
    expect((await exit)[0]).toBe(0);
  }
}

// Opaque app continuations belong to one issuer. Check the two cursor
// fields against one another, then follow each on its original connection.
function firstPage(data: Record<string, unknown>) {
  const { page, value } = data.value as {
    page: { nextCursor: string };
    value: { nextCall: { name: string; arguments: { page: { cursor: string } } } };
  };
  expect(page.nextCursor).toBeTruthy();
  expect(value.nextCall.arguments.page.cursor).toBe(page.nextCursor);
  const next = structuredClone(value.nextCall);
  page.nextCursor = value.nextCall.arguments.page.cursor = '<issued>';
  return next;
}

function lastPage(data: Record<string, unknown>, cursor: string) {
  const { page } = data.value as { page: { cursor: string; nextCursor: string | null } };
  expect(page.nextCursor).toBeNull();
  expect(page.cursor).toBe(cursor);
  page.cursor = '<issued>';
  return data;
}

test('the default server and CLI deliver the same selected facts and text', async () => {
  const client = new Client({ name: 'task-delivery', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: root }));
    const listed = await client.listTools();
    expect(listed.tools.map(t => t.name).sort()).toEqual([
      'aurelia_check', 'aurelia_explain', 'aurelia_find_guidance', 'aurelia_framework',
      'aurelia_map', 'aurelia_migration', 'aurelia_read_guidance', 'aurelia_rename',
    ]);
    const requests = [
      { name: 'aurelia_rename', arguments: { ...position, page: { size: 1 } } },
      rename,
      { name: 'aurelia_explain', arguments: { filePath: 'src/product-card.html', line: 2, character: 10 } },
      { name: 'aurelia_check', arguments: { page: { size: 0 } } },
      { name: 'aurelia_framework', arguments: { filePath: position.filePath } },
      { name: 'aurelia_migration', arguments: { compareTo: 'redesign-2595-a46dfd2565' } },
      { name: 'aurelia_rename', arguments: { ...position, character: 29, newName: 'public-label' } },
      { name: 'aurelia_migration', arguments: { compareTo: '2.0.0-rc.1' } },
      { name: 'aurelia_check', arguments: { view: 'summary' } },
      { name: 'aurelia_map', arguments: { filePath: 'src/product-card.html' } },
      { name: 'aurelia_rename', arguments: { filePath: position.filePath, offset: 230, newName: 'public-label' } },
      { name: 'aurelia_framework', arguments: { view: 'packages', packageName: '@aurelia/runtime-html' } },
    ].map(request => ({ ...request, arguments: { ...request.arguments, workspaceRoot: root } }));
    const request = requests[0]!;
    const replies = [await ask(client, request.name, request.arguments)];
    const mcpNext = firstPage(replies[0]!.data);
    const tail = await ask(client, mcpNext.name, mcpNext.arguments);
    expect(tail.data.value).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
    for (const other of requests.slice(1)) replies.push(await ask(client, other.name, other.arguments));
    const find = { name: 'aurelia_find_guidance', arguments: { query: 'route parameters' } };
    const docs = await ask(client, find.name, find.arguments);
    const first = (docs.data.value as { items: {documentPath:string;sectionAnchor:string}[] }).items[0]!;
    const read = { name: 'aurelia_read_guidance', arguments: { documentPath: first.documentPath, sectionAnchor: first.sectionAnchor } };
    const fetched = await ask(client, read.name, read.arguments);
    expect(fetched.text).toContain('getRouteParameters');
    replies.push(docs, fetched);
    await withCli(root, async invoke => {
      const first = await invoke(requests[0]!);
      const cliNext = firstPage(first);
      expect(cliNext.arguments.page.cursor).not.toBe(mcpNext.arguments.page.cursor);
      expect(first).toEqual({ ...replies[0]!.data, generatedAt: expect.any(String) });
      expect(lastPage(await invoke(cliNext), cliNext.arguments.page.cursor)).toEqual({
        ...lastPage(tail.data, mcpNext.arguments.page.cursor), generatedAt: expect.any(String),
      });
      const remaining = [...requests, find, read];
      for (let i = 1; i < remaining.length; ++i) {
        expect(await invoke(remaining[i]!)).toEqual({ ...replies[i]!.data, generatedAt: expect.any(String) });
      }
    });
    const text = spawnSync(process.execPath, [cli, 'rename', '--filePath', position.filePath,
      '--line', '9', '--character', '45', '--newName', 'headlineText'], { cwd: root, encoding: 'utf8' });
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout.trimEnd()).toBe(replies[1]!.text);
    expect(text.stdout).toContain('Preserve explicit public aliases');
    expect(text.stdout).toContain('src/product-card.ts@229..242');
    expect(text.stdout).toContain('src/product-card.html@37..46');
    expect(replies[2]!.text).toContain('labelText');
    expect(replies[3]!.text).not.toContain('\\u000a');
    // Same line as the internal member, but the TS literal selects the public name.
    const alias = replies[6]!;
    expect(replies[10]!.text).toBe(alias.text);
    const plan = (alias.data.value as { value: {
      edits: unknown[]; recheckCall: { name: string; arguments: Record<string, unknown> };
    } }).value;
    const verified = await ask(client, plan.recheckCall.name, plan.recheckCall.arguments);
    expect(verified.data.value).toMatchObject({ result: 'answered', value: { edits: plan.edits } });
    expect(alias.data.value).toMatchObject({
      selection: 'exact', value: { status: 'available', editCount: 2, candidateCount: 0 },
    });
    expect(alias.text).toContain('src/product-card.ts@229..242 [bindable-attribute-alias-declaration]');
    expect(alias.text).toContain('src/app.html@54..67 [bindable-attribute]');
    expect(alias.text).not.toContain('src/product-card.html');
    await ask(client, rename.name, rename.arguments, true);
    await ask(client, 'aurelia_check', { workspaceRoot: root, queryKind: 'routes' }, true);
    const unsupported = spawnSync(process.execPath, [cli, 'migration',
      '--compareTo', 'redesign-2595', '--siteId', 'example', '--detail', 'compact'], { cwd: root, encoding: 'utf8' });
    expect(unsupported.status).toBe(1);
    expect(unsupported.stderr).toContain('detail: unsupported projection detail; use full.');
    const bad = await ask(client, read.name, { patternId: 'missing-pattern' }, true);
    expect(bad.text).toContain(find.name);
    expect(bad.text).not.toContain('aurelia_pattern_menu');
  } finally { await client.close(); }
}, 120_000);

test('JSONL: an owned file can outlive a reviewed spelling and a comparable template scope', async () => {
  const app = routerReviewApp();
  const filePath = 'app.html';
  const scope = { workspaceRoot: app.root, filePath };
  const script = declarations.replace('class App {}', 'class App { stock = 5; }');
  const html = '<!-- 📦 -->\r\n<p>${stock}</p>';
  const updated = html + '<p>${missing} ${notHere}</p>';
  const plan = { name: 'aurelia_rename', arguments: {
    ...scope, newName: 'count', expectedText: 'stock', offset: html.indexOf('stock') + 1, page: { size: 1 },
  } };
  try {
    app.save('app.ts', script);
    app.save(filePath, html);
    await withCli(app.root, async invoke => {
      const baseline = await invoke({ name: 'aurelia_check', arguments: { ...scope, view: 'baseline' } });
      const { compareCall } = (baseline.value as { value: { compareCall: { name: string; arguments: object } } }).value;
      app.save(filePath, updated);
      const delta = await invoke({ ...compareCall, arguments: { ...compareCall.arguments, page: { size: 1 } } });
      expect(delta.value).toMatchObject({ value: { comparison: 'reported', totals: { added: 2 } } });
      const changePage = firstPage(delta);
      const preview = await invoke(plan);
      expect(preview.value).toMatchObject({ value: { editCount: 2 } });
      const { recheckCall } = (preview.value as { value: { recheckCall: object } }).value;
      const editPage = firstPage(preview);
      expect((await invoke(recheckCall)).value).toMatchObject({ result: 'answered', value: { editCount: 2 } });

      app.save(filePath, '<p/>');
      for (const call of [editPage, recheckCall]) {
        const lost = await invoke(call);
        expect(lost.value).toMatchObject({ result: 'invalid', summary: expect.stringContaining('source location') });
        expect((lost.value as { value: object }).value).toEqual({ projectKey: expect.any(String), nextCall: null });
      }
      app.save(filePath, updated);
      app.save('app.ts', script.replace("import template from './app.html';", "const template = '<main>OK</main>';"));
      const detached = await invoke(changePage);
      expect(detached.value).toMatchObject({ result: 'invalid', coverage: 'not-applicable' });
      expect((detached.value as { value: object }).value).toEqual({ projectKey: expect.any(String), nextCall: null });
      expect((await invoke(compareCall)).value).toMatchObject({ result: 'answered', value: { comparison: 'unavailable' } });
      app.save('app.ts', script);
      expect((await invoke(compareCall)).value).toMatchObject({ value: { comparison: 'reported', totals: { added: 2 } } });
      expect((await invoke(plan)).value).toMatchObject({ value: { editCount: 2, selectedText: 'stock' } });
      expect(readFileSync(path.join(app.root, filePath), 'utf8')).toBe(updated);
    });
  } finally { app.dispose(); }
}, 120_000);

test('an expired check page offers a fresh read of just that scope, never a continuation or a new baseline', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'check-recovery', version: '1' });
  const workspace = { workspaceRoot: app.root, excludedWorkspaceRoots: ['old'] };
  const file = 'app.html';
  const scope = { ...workspace, filePath: file, projectKey: 'warehouse' };
  const markup = '<!-- 📦 -->\r\n<p>${missing} ${notHere} ${stock}</p>';
  const request = { ...scope, page: { size: 1 } };
  const check = (args: object) => ask(client, 'aurelia_check', { ...args });
  type Call = { name: string; arguments: Record<string, unknown> };
  async function verifyBothPages(first: Record<string, unknown>, next: Call, source: string, field: string) {
    const tail = (await ask(client, next.name, next.arguments)).data;
    const rows = [first, tail].flatMap(response => {
      expect(response.value).toMatchObject({ result: 'answered', page: { totalRows: 2, returnedRows: 1 } });
      return (response.value as { value: { rows: unknown[] } }).value.rows;
    });
    expect(tail.value).toMatchObject({ value: { nextCall: null } });
    expect(rows).toHaveLength(2);
    for (const token of [field, 'notHere']) {
      const start = source.indexOf(token);
      expect(rows).toContainEqual(expect.objectContaining({
        source: expect.objectContaining({ path: file, start, end: start + token.length }),
        summary: expect.stringContaining(token),
      }));
    }
  }
  async function recover(call: Call) {
    const { data, text } = await ask(client, call.name, call.arguments);
    expect(data.value).toMatchObject({
      result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } },
      value: { nextCall: null, restartCall: { name: 'aurelia_check' } },
    });
    const restart = (data.value as { value: { restartCall: Call } }).value.restartCall;
    expect(data.value).not.toHaveProperty('value.rows');
    expect(data.value).not.toHaveProperty('value.baselineId');
    expect(restart.arguments).toEqual({ ...call.arguments, page: { size: 1 } });
    expect(text).toContain('Restart call: ' + JSON.stringify(restart));
    expect(text).not.toContain('Next call:');
    return (await ask(client, restart.name, restart.arguments)).data;
  }
  try {
    app.save('package.json', JSON.stringify({ name: 'warehouse', dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' } }));
    app.save('app.ts', declarations.replace('class App {}', 'class App { stock = 5; }'));
    app.save(file, markup);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const baseline = (await check({ ...scope, view: 'baseline' })).data.value as { value: { baselineId: string } };
    const since = baseline.value.baselineId;
    expect(since).toBeTruthy();
    const first = (await check(request)).data;
    const next = firstPage(first);
    // Another read of the same workspace need not invalidate a live page.
    await ask(client, 'aurelia_framework', { ...workspace, projectKey: scope.projectKey, view: 'rules' });
    await verifyBothPages(first, next, markup, 'missing');

    // Same-size replacement changes an earlier finding. The caller must
    // discard the prior pages even if the remaining finding hasn't moved.
    const edited = markup.replace('missing', 'changed');
    app.save(file, edited);
    const fresh = await recover(next);
    await verifyBothPages(fresh, firstPage(fresh), edited, 'changed');
    const changed = firstPage((await check({ ...request, since })).data);
    app.save(file, markup);
    expect((await recover(changed)).value).toMatchObject({
      result: 'answered', value: { comparison: 'reported', since, rows: [], totals: { unchanged: 2 } },
    });
    const malformed = await check({ ...request, page: { cursor: 'not-this-page' } });
    expect(malformed.data.value).toMatchObject({ result: 'invalid' });
    expect(malformed.data.value).not.toHaveProperty('value.restartCall');
  } finally { await client.close(); app.dispose(); }
}, 120_000);

test('project tasks refuse ambiguous and foreign owners, and an old edit page cannot survive a save', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-tasks-'));
  const client = new Client({ name: 'selection', version: '1' });
  try {
    for (const app of ['first', 'second']) {
      const dir = path.join(workspaceRoot, app);
      mkdirSync(path.join(dir, 'src'), { recursive: true });
      for (const file of ['app.ts', 'app.html', 'product-card.ts', 'product-card.html', 'main.ts', 'display-hint.ts', 'aurelia-assets.d.ts']) {
        copyFileSync(path.join(root, 'src', file), path.join(dir, 'src', file));
      }
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: app, dependencies: { aurelia: '2.0.0-rc.2' } }));
      const dependencies = fileURLToPath(new URL('../../semantic-runtime/node_modules/', import.meta.url)).replaceAll('\\', '/');
      writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
        module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', types: [], skipLibCheck: true,
        paths: { aurelia: [dependencies + 'aurelia/dist/types/index.d.ts'], '@aurelia/*': [dependencies + '@aurelia/*/dist/types/index.d.ts'] },
      } }));
    }
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const projects = await ask(client, 'aurelia_check', { workspaceRoot });
    expect(projects.data.value).toMatchObject({ selection: 'ambiguous' });
    const packages = { workspaceRoot, view: 'packages', packageName: 'aurelia', page: { size: 0 } };
    const ambiguous = await ask(client, 'aurelia_framework', packages);
    expect(ambiguous.data.value).toMatchObject({ selection: 'ambiguous', value: { view: 'projects' } });
    expect(ambiguous.text).toContain('aurelia_framework was not run');
    await ask(client, 'aurelia_framework', { workspaceRoot, packageName: 'aurelia' }, true);
    const scoped = await ask(client, 'aurelia_framework', { ...packages, projectKey: 'second' });
    expect(scoped.data.value).toMatchObject({ page: { returnedRows: 0 }, value: {
      view: 'packages', projectKey: 'second', packageName: 'aurelia', active: { packages: [] },
    } });
    const pick = JSON.parse(scoped.text.match(/^Next call: (.+)$/m)![1]!);
    const edges = await ask(client, pick.name, pick.arguments);
    expect(edges.text).toContain('second/src/');
    expect(edges.text).not.toContain('first/src/');
    const staleProject = await ask(client, pick.name, { ...pick.arguments, projectKey: 'first' });
    expect(staleProject.data.value).toMatchObject({ result: 'invalid' });
    const args = { ...rename.arguments, filePath: 'second/' + position.filePath, workspaceRoot, page: { size: 1 } };
    const first = await ask(client, rename.name, args);
    expect(first.data.value).toMatchObject({ selection: 'exact', page: { returnedRows: 1, totalRows: 2 } });
    const next = JSON.parse(first.text.match(/^Next call: (.+)$/m)![1]!);
    expect(next.arguments.projectKey).toBe('second');
    expect((await ask(client, next.name, next.arguments)).data.value).toMatchObject({ result: 'answered' });
    expect((await ask(client, rename.name, { ...args, projectKey: 'first' })).data.value).toMatchObject({ selection: 'absent' });
    const file = path.join(workspaceRoot, args.filePath);
    writeFileSync(file, readFileSync(file, 'utf8').replace('labelText', ''));
    const stale = await ask(client, next.name, next.arguments);
    expect(stale.data.value).toMatchObject({ result: 'invalid' });
    expect(stale.text).not.toContain('Proposed edits');

    // Unknown public mapping can produce many candidates, or none at all.
    // The compact task response must not promise rows it has not included.
    const original = readFileSync(path.join(root, position.filePath), 'utf8');
    writeFileSync(file, original.replace("'display-label'", 'getAttribute() ') + '\ndeclare function getAttribute(): string;');
    const { newName, ...reference } = args;
    const open = await ask(client, rename.name, reference);
    expect(open.data.value).toMatchObject({ coverage: 'open', value: { candidateCount: 0 } });
    expect(open.text).toContain("The bindable attribute name for 'product-card.labelText' is unresolved.");
    expect(open.text).toContain('Check its configuration before editing.');
    writeFileSync(path.join(workspaceRoot, 'second/src/app.html'),
      '<product-card label-text.bind="aliasLabel"></product-card>\n'.repeat(7));
    const refused = await ask(client, rename.name, { ...reference, newName });
    const result = refused.data.value as { summary: string; value: { candidateRows: unknown[] } };
    expect(result).toMatchObject({ coverage: 'open', value: { candidateCount: 7, edits: [] } });
    expect(result.value.candidateRows).toHaveLength(5);
    expect(refused.text).toContain('No edit plan.');
    expect(refused.text).toContain('Unproven candidates: 7');
    expect(refused.text).toContain('Only the first 5 candidates shown.');
    expect(refused.text).not.toContain('Additional candidates in structuredContent');
    expect(refused.text.split(result.summary)).toHaveLength(2);
  } finally {
    await client.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 120_000);
