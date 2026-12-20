import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

const server = fileURLToPath(new URL('../../packages/mcp/out/server.js', import.meta.url));
const local = createRequire(server);
const { Client } = local('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = local('@modelcontextprotocol/sdk/client/stdio.js');

async function connect(root) {
  const client = new Client({ name: 'dispatch-history', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server], cwd: root, stderr: 'pipe' });
  transport.stderr?.resume();
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close();
    throw error;
  }
  return client;
}

// Don't trust a row count. The two providers have the same definition
// name and identical binding spans, but distinct physical source files.
function request(world, provider, size) {
  const filePath = path.join(path.dirname(provider === 'night' ? world.night : world.entry), 'shift.html');
  return {
    name: 'aurelia_migration',
    arguments: { workspaceRoot: world.root, projectKey: 'dispatch-counter', compareTo: 'freeze-5ca34bb1f0',
      view: 'rules', area: 'bindings', filePath, page: { size } },
  };
}

function sites(file) {
  const source = readFileSync(file, 'utf8');
  return [['array-index-resubscribe', 'trips[0]'], ['show-detach-guard', 'show.bind="expanded"']].map(([rule, name]) => {
    const start = source.indexOf(name);
    if (start < 0) throw new Error('Missing dispatch anchor ' + name);
    return { rule, start, end: start + name.length };
  });
}

function matches(rows, file, expected) {
  return rows?.length === expected.length && expected.every(({ rule, start, end }, i) => {
    const row = rows[i];
    return row.rule === rule && row.source?.filePath && path.resolve(row.source.filePath) === file
      && row.source.start === start && row.source.end === end;
  });
}

// A page can still point at the right file and span but describe the
// previous provider's rule reading. Compare facts, not transient IDs.
function sameReading(actual, current) {
  return actual.status === current.status && actual.before === current.before && actual.after === current.after;
}

/** Follow actual issued pages, including when a link stops selecting the
 * source but both projects and both template files remain on disk. */
export async function replay(steps) {
  const world = createDispatchWorld();
  const evidence = [];
  const views = { day: request(world, 'day', 1).arguments.filePath, night: request(world, 'night', 1).arguments.filePath };
  let client, held;
  const fail = signature => ({ status: 'fail', signature: 'migration:' + signature, evidence });
  const invalid = () => ({ status: 'invalid', evidence });
  async function ask(input, action, provider, state) {
    client ??= await connect(world.root);
    const reply = await client.callTool(input);
    if (reply.isError || !reply.structuredContent?.value) throw new Error('Migration request did not produce an answer');
    const { result, selection, value } = reply.structuredContent.value;
    evidence.push({ action, provider, active: state.provider, input: state.digest, result, selection,
      rules: value.rows?.map(row => ({
        rule: row.rule, status: row.status,
        source: row.source?.filePath === views.day ? 'day' : row.source?.filePath === views.night ? 'night' : 'other',
      })) ?? [], more: !!value.nextCall });
    if (observeDispatch(world).digest !== state.digest) throw new Error('Application changed during a read');
    return { result, selection, ...value };
  }
  try {
    for (const action of steps) {
      if (action === 'restart') {
        await client?.close();
        client = held = undefined;
        continue;
      }
      if (!['hold', 'page', 'inspect'].includes(action)) {
        world.apply(action);
        if (held && observeDispatch(world).digest !== held.digest) held.changed = true;
        continue;
      }
      const state = observeDispatch(world);
      if (action === 'hold') {
        if (state.provider === 'detached') return invalid();
        const first = request(world, state.provider, 1);
        const file = first.arguments.filePath;
        const answer = await ask(first, action, state.provider, state);
        if (answer.result !== 'answered' || !matches(answer.rows, file, sites(file).slice(0, 1))) {
          return fail('hold:wrong-source');
        }
        const next = answer.nextCall;
        if (!next?.arguments?.page?.cursor || next.name !== first.name
          || next.arguments.filePath !== file || next.arguments.workspaceRoot !== world.root
          || next.arguments.compareTo !== first.arguments.compareTo || next.arguments.view !== first.arguments.view
          || next.arguments.area !== first.arguments.area
          || next.arguments.projectKey !== first.arguments.projectKey) return fail('hold:bad-continuation');
        held = { provider: state.provider, first: answer.rows[0], next, digest: state.digest, changed: false };
        continue;
      }
      if (action === 'page' && !held) return invalid();
      const page = action === 'page' ? await ask(held.next, action, held.provider, state) : null;
      for (const provider of page ? [held.provider] : ['day', 'night']) {
        const input = request(world, provider, 5);
        const fresh = await ask(input, 'inspect', provider, state);
        if (provider !== state.provider) {
          if (fresh.result !== 'answered' || fresh.selection !== 'absent' || fresh.rows?.length || fresh.nextCall) {
            return fail('inactive:unexpected-evidence');
          }
          if (page && (page.result !== 'invalid' || page.rows?.length || page.nextCall)) {
            return fail(page.result === 'answered' && page.selection === 'absent'
              ? 'orphaned-cursor:answered-absent' : 'orphaned-cursor:continued');
          }
          continue;
        }
        const file = input.arguments.filePath;
        const expected = sites(file);
        if (fresh.result !== 'answered' || fresh.nextCall || !matches(fresh.rows, file, expected)) {
          return fail('active:wrong-source');
        }
        if (!page) continue;
        // A restored workspace can retire a cursor, even when a fresh
        // request returns identical sites. Never silently restart a page.
        if (page.result === 'invalid' && held.changed && !page.rows?.length && !page.nextCall) continue;
        if (page.result !== 'answered' || page.nextCall || !matches(page.rows, file, expected.slice(1))) {
          return fail('page:wrong-continuation');
        }
        if (!sameReading(held.first, fresh.rows[0]) || !sameReading(page.rows[0], fresh.rows[1])) {
          return fail('page:mixed-readings');
        }
      }
    }
    return evidence.length === 0 ? invalid() : { status: 'pass', evidence };
  } finally {
    try { await client?.close(); } finally { world.dispose(); }
  }
}
