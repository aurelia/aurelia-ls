import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  SemanticRouterMigrationEntry,
  SemanticRuntimeAnswer,
  SemanticRuntimeSummary,
} from '@aurelia-ls/semantic-runtime';
import { expect, test } from 'vitest';
import type { AureliaMcpRouterMigration } from '../src/router-migration.js';
import { AureliaMcpSemanticRuntimeAdapter, projectDetachedAureliaMcpResponse } from '../src/runtime-adapter.js';
import { declarations, links, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { server } from './support/entries.js';

const projectTool = 'aurelia_project_configurations';
const proposal = { view: 'router-migration', compareTo: 'redesign-2595' } as const;
const corrected = 'redesign-2595-a46dfd2565';
const markup = '<!-- 📚 -->\r\n<a load="reports">another</a>\r\n<a load.bind="destination">bound</a>\r\n' + links;
const script = `import { IRouter as Navigation } from '@aurelia/router';
import { resolve as inject } from '@aurelia/kernel';
const cache = { load(value: string) { return value; } };
` + declarations.replace('class App {}', `class App {
  router = inject(Navigation);
  destination = 'reports';
  first() { return this.router.load('reports'); }
  again() { return this.router.load('reports'); }
  stable() { return this.router.load('archive'); }
  dynamic(input: string) { return this.router.load(input); }
  unrelated() { return cache.load('reports'); }
}`);

function changedBare(row: SemanticRouterMigrationEntry) {
  return row.status === 'changed' && row.before?.destination?.component === 'Archive'
    && row.after?.destination?.component === 'Report';
}

test('stdio: discover, page and re-read exact migration evidence, then save, recheck and restore', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'migration-review', version: '1' });
  const workspace = { workspaceRoot: app.root, projectRootHints: [app.root], excludedWorkspaceRoots: [path.join(app.root, 'excluded')] };
  const call = async (name: string, args: Record<string, unknown>) =>
    await client.callTool({ name, arguments: args }) as CallToolResult;
  async function read<T>(name: string, args: Record<string, unknown>, expected = 'answered') {
    const reply = await call(name, args);
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as SemanticRuntimeAnswer<T>;
    expect(answer.result, text).toBe(expected);
    return { answer, text, value: answer.value };
  }

  try {
    // The cursor fixture aliases declarations only. Proving an injected
    // receiver also needs physical runtime entries at the same importer.
    const packages = path.join(app.root, 'node_modules/@aurelia');
    mkdirSync(packages, { recursive: true });
    for (const name of ['router', 'runtime-html', 'kernel']) {
      const owner = realpathSync(new URL('../../semantic-runtime/node_modules/@aurelia/' + name, import.meta.url));
      symlinkSync(owner, path.join(packages, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    app.save('tsconfig.json', JSON.stringify({ compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
    } }));
    app.save('app.html', markup);
    app.save('app.ts', script);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, '--expert'], cwd: app.root }));
    const tools = await client.listTools();
    expect(tools.tools.find(t => t.name === projectTool)?.description).toContain('view=router-migration');
    expect(tools.tools.find(t => t.name === 'aurelia_router_overview')?.description).toContain(projectTool);
    expect(client.getInstructions()).toContain('compareTo=' + corrected);
    const map = await read<SemanticRuntimeSummary>('aurelia_workspace_overview', { ...workspace, projectPage: { size: 10 } });
    const { projectKey } = JSON.parse(map.text.match(/^Project: (.+)$/m)![1]!);
    const base = { ...workspace, projectKey, ...proposal };
    for (const bad of [
      { projectKey: '' }, { compareTo: undefined }, { compareTo: 'master-af62886741' }, { compareTo: 'ga' },
      { kind: 'js' }, { status: 'verified' }, { rowId: 'x'.repeat(129) }, { siteId: '' },
      { sourceFilePaths: [] }, { source: { filePath: 'relative.html' } },
      { source: { filePath: path.join(app.root, 'app.html'), line: 1 } },
      { target: proposal.compareTo }, { page: { cursor: 'x'.repeat(513) } },
      { view: 'framework', status: 'changed' }, { view: 'build', compareTo: undefined, kind: 'guard' },
      { view: undefined, compareTo: undefined, siteId: 'row' },
    ]) expect((await call(projectTool, { ...base, ...bad })).isError, JSON.stringify(bad)).toBe(true);
    // The full framework and its inventory are related but not the same review.
    const compareTo = 'freeze-5ca34bb1f0';
    const frozen = { ...workspace, projectKey, compareTo };
    type Link = { name: string; arguments: Record<string, unknown> };
    const framework = await read<{ navigationCall: Link }>(projectTool, { ...frozen, view: 'framework', page: { size: 0 } });
    const inspect = framework.value.navigationCall;
    expect(inspect).toMatchObject({ name: projectTool, arguments: { ...frozen, view: 'router-migration' } });
    expect(framework.text).toContain(JSON.stringify(inspect));
    const inventory = await read<{ rulesCall: Link; nextCall: Link }>(inspect.name, inspect.arguments);
    const { rulesCall, nextCall } = inventory.value;
    expect(rulesCall.arguments).toMatchObject({ ...frozen, view: 'framework' });
    expect(inventory.text).toContain(JSON.stringify(rulesCall));
    expect((await read(rulesCall.name, rulesCall.arguments)).value).toEqual(framework.value);
    expect(nextCall.arguments).toMatchObject({ ...frozen, view: 'router-migration' });
    expect((await read(nextCall.name, nextCall.arguments)).value).toMatchObject({
      view: 'router-migration', target: compareTo, targetRevision: '5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d',
    });
    const candidate = 'candidate-5e3888dfe6';
    const later = await read<{ navigationCall: Link }>(projectTool, {
      ...frozen, compareTo: candidate, view: 'framework', page: { size: 0 },
    });
    const visit = later.value.navigationCall;
    expect(visit.arguments).toMatchObject({ ...workspace, compareTo: candidate, view: 'router-migration' });
    const toCandidate = await read<{ rulesCall: Link }>(visit.name, visit.arguments);
    expect(toCandidate.value).toMatchObject({
      target: candidate, targetRevision: '5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48',
      rulesCall: { arguments: { ...workspace, projectKey, compareTo: candidate, view: 'framework' } },
    });
    expect(toCandidate.text).toContain(JSON.stringify(toCandidate.value.rulesCall));
    await read(projectTool, { ...nextCall.arguments, compareTo: candidate }, 'invalid');
    // The pins are distinct cursor choices, not aliases for one another.
    const at = { filePath: 'app.html', line: 1, character: 10 };
    for (const routerComparison of [proposal.compareTo, corrected, compareTo, candidate]) {
      const { value } = await read('aurelia_template_cursor_info', { ...workspace, projectKey, cursor: at, routerComparison });
      expect(value).toMatchObject({ routerComparison: { target: routerComparison } });
    }
    expect((await call('aurelia_template_cursor_info', {
      ...workspace, projectKey, cursor: at, routerComparison: 'master-af62886741',
    })).isError).toBe(true);
    const review = (input: Record<string, unknown> = {}) =>
      read<AureliaMcpRouterMigration>(projectTool, { ...base, ...input });
    async function invalid(input: Record<string, unknown>) {
      const result = await read<AureliaMcpRouterMigration>(projectTool, { ...base, ...input }, 'invalid');
      expect(result.value.rows).toHaveLength(0);
      expect(result.value.nextCall).toBeNull();
      expect(result.value.editReview).toBeNull();
      expect(result.value.siteCall).toBeNull();
      expect(result.text).toContain('Restart');
      expect(result.text).not.toMatch(/Alternative:|Next call:|rowId=|Change review|Site call:/);
      return result;
    }

    const summary = await review({ page: { size: 0 } });
    const { totals } = summary.value;
    expect(summary.value).toMatchObject({
      projectKey, target: proposal.compareTo, activeProfile: 'installed', selected: totals, rows: [],
      pageCounts: { rows: 0, sites: 0 },
    });
    expect(summary.value.targetRevision).toMatch(/^1f1641b78b/);
    expect(summary.text).toContain(summary.value.targetRevision);
    expect(summary.text).toContain(`Project: ${totals.rows} rows, ${totals.sites} sites`);
    expect(summary.text).toContain('This page: 0 rows, 0 sites');
    expect(summary.value.manualChecks.length).toBeGreaterThan(0);
    for (const check of summary.value.manualChecks) expect(summary.text).toContain(check);
    expect(totals.changed).toBeGreaterThanOrEqual(4);
    expect(totals.unchanged).toBeGreaterThan(0);
    expect(totals.unknown + totals.gap).toBeGreaterThan(0);
    expect(totals.notOurs).toBeGreaterThan(0);
    expect(summary.answer.coverage).toBe('open');

    // Replay the public call visible in text, without reconstructing the
    // input from the semantic request or dropping the workspace boundaries.
    const all: SemanticRouterMigrationEntry[] = [];
    let current = summary;
    while (current.value.nextCall != null) {
      const next = JSON.parse(current.text.match(/^Next call: (.+)$/m)![1]!);
      expect(next).toEqual(current.value.nextCall);
      expect(next).toMatchObject({ name: projectTool, arguments: { ...base, page: { cursor: current.answer.page!.nextCursor } } });
      expect(next.arguments.page.size).toBeGreaterThan(0);
      current = await read<AureliaMcpRouterMigration>(next.name, next.arguments);
      expect(current.value.revision).toBe(summary.value.revision);
      expect(current.value.totals).toEqual(totals);
      expect(current.value.pageCounts.rows).toBe(current.value.rows.length);
      expect(current.value.rows.length).toBeGreaterThan(0);
      for (const row of current.value.rows) {
        expect(current.text).toContain(`rowId=${row.id} siteId=${row.siteId}`);
        expect(current.text).toContain(`${row.source.filePath}@${row.source.start}..${row.source.end}`);
        expect(current.text).toContain(row.reason);
        for (const field of [row.before, row.after, row.legacy]) {
          if (field) expect(current.text).toContain(field.summary);
        }
        for (const check of [...row.manualChecks, ...row.omissions]) expect(current.text).toContain(check);
        all.push(row);
      }
      expect(all.length).toBeLessThanOrEqual(totals.rows);
    }
    expect(new Set(all.map(row => row.id)).size).toBe(totals.rows);
    expect(new Set(all.map(row => row.siteId)).size).toBe(totals.sites);
    const templates = all.filter(row => row.kind === 'template' && changedBare(row)
      && markup.slice(row.source.start, row.source.end) === 'load="reports"');
    const calls = all.filter(row => row.kind === 'imperative' && changedBare(row));
    expect(templates).toHaveLength(2);
    expect(calls).toHaveLength(2);
    expect(templates[0]!.source.start).not.toBe(templates[1]!.source.start);
    expect(calls[0]!.source.start).not.toBe(calls[1]!.source.start);
    for (const row of calls) {
      expect(script.slice(row.source.start, row.source.end)).toBe("'reports'");
      expect(row.before?.href).toBeNull();
    }
    const link = templates[0]!;
    expect(link.before?.href).toBe('/reports');
    expect(link.after?.href).toBe('/reports');
    expect(markup.slice(link.source.start, link.source.end)).toContain('reports');
    const detail = await review({ rowId: link.id });
    expect(detail.value.rows).toEqual([link]);
    expect(detail.value.selected.rows).toBe(1);
    expect(detail.text).toContain('Selected: 1 row, 1 site.');
    expect(detail.text).toContain('Archive');
    expect(detail.text).toContain('Report');
    expect(link.alternatives.length).toBeGreaterThan(0);
    for (const option of link.alternatives) {
      expect(detail.text).toContain(option.preserves);
      expect(detail.text).toContain(option.tradeoff);
    }
    const site = await review({ siteId: calls[0]!.siteId });
    expect(site.value.rows).toEqual([calls[0]]);
    expect(site.value.editReview).toMatchObject({ status: 'refused', edit: null });
    const source = { filePath: link.source.filePath, offset: link.source.start };
    expect((await review({ source })).value.rows).toEqual([link]);

    // Neither a placement nor a filtered site may authorize an edit. Follow
    // the site call from text, clearing filters but keeping workspace scope.
    for (const [origin, replacement] of [[link, 'load="route: reports"'], [calls[0]!, "{ component: 'reports' }"]] as const) {
      const focused = await review({
        compareTo: corrected, status: 'changed', kind: origin.kind,
        source: { filePath: origin.source.filePath, offset: origin.source.start },
      });
      const row = focused.value.rows[0]!;
      expect(focused.value.editReview).toBeNull();
      const call = JSON.parse(focused.text.match(/^Site call: (.+)$/m)![1]!);
      expect(call).toEqual(focused.value.siteCall);
      expect(call).toEqual({
        name: projectTool, arguments: { ...base, compareTo: corrected, siteId: row.siteId, page: { size: 200 } },
      });
      for (const extra of [{ rowId: row.id }, { status: 'changed' }, { page: { size: 0 } }]) {
        const filtered = await review({ ...call.arguments, ...extra });
        expect(filtered.value.editReview).toBeNull();
        expect(filtered.text).not.toContain('Proposal only at');
      }
      const trial = await read<AureliaMcpRouterMigration>(call.name, call.arguments);
      expect(trial.value.editReview).toMatchObject({
        status: 'proposed', revision: focused.value.revision, siteId: row.siteId,
        inventoryBasisRevision: trial.answer.analysisBasis!.revision, projectKey, target: corrected,
        edit: { source: row.source, oldText: row.text, newText: replacement },
        placements: [{
          rowId: row.id,
          editedBefore: { destination: { component: 'Archive' } },
          editedAfter: {
            destination: { component: 'Archive' }, address: '/archive',
            saved: { component: origin.kind === 'template' ? 'Report' : 'Archive' },
            previousHref: origin.kind === 'template' ? { component: 'Report' } : null,
            previousAddress: { component: 'Archive' },
          },
        }],
      });
      expect(trial.text).toContain(JSON.stringify(replacement));
      expect(trial.text).toContain('No writes.');
      if (origin.kind === 'template') {
        expect(row.after).toMatchObject({
          previousHref: { component: 'Report' }, previousAddress: { component: 'Archive' },
        });
        expect(focused.text).toContain('old href: Report');
        expect(focused.text).toContain('old written URL: Archive');
      }
    }

    const scope = { status: 'changed', kind: 'imperative', page: { size: 1 } };
    const one = await review(scope);
    expect(one.value.selected).toMatchObject({ rows: 2, imperative: 2, template: 0 });
    expect(one.value.pageCounts.rows).toBe(1);
    expect(one.answer.coverage).toBe('open');
    expect(one.value.nextCall!.arguments).toMatchObject({ kind: scope.kind, status: scope.status });
    const cursor = one.answer.page!.nextCursor!;
    const crossed = await invalid({ ...scope, compareTo: corrected, page: { cursor } });
    expect(crossed.answer.page?.cursorProblem?.kind).toBe('query-mismatch');
    expect((await invalid({ compareTo: corrected, rowId: link.id })).value.selectionProblem).toBe('row-not-found');
    expect((await invalid({ compareTo: corrected, siteId: link.siteId })).value.selectionProblem).toBe('site-not-found');
    const changedQuery = await invalid({ kind: 'template', status: scope.status, page: { cursor } });
    expect(changedQuery.answer.page?.cursorProblem?.kind).toBe('query-mismatch');
    expect((await invalid({ page: { size: 0, cursor: 'garbage' } })).answer.page?.cursorProblem?.kind).toBe('malformed');
    const outside = await review({ owner: 'unrelated owner' });
    expect(outside.value.selected.rows).toBe(0);
    expect(outside.value.totals).toEqual(totals);
    expect(outside.value.manualChecks).toEqual(summary.value.manualChecks);
    expect(outside.text).toContain('Selected: 0 rows, 0 sites');
    expect(outside.text).toContain('Remove the filters');
    expect(outside.text).not.toContain('Next call:');
    for (const check of outside.value.manualChecks) expect(outside.text).toContain(check);
    const foreign = await read<unknown>(projectTool, {
      ...base, view: 'framework', page: { cursor },
    }, 'invalid');
    expect(foreign.answer.page?.cursorProblem?.kind).toBe('query-mismatch');

    // Same HTML and offsets, different route table. No old placement is
    // safe to reuse, even though its authored literal is still present.
    app.save('app.ts', script.replace("id:'reports'", "id:'records'"));
    expect((await invalid({ ...scope, page: { cursor } })).answer.page?.cursorProblem?.kind).toBe('stale');
    expect((await invalid({ rowId: link.id })).value.selectionProblem).toBe('row-not-found');
    expect((await invalid({ siteId: calls[0]!.siteId })).value.selectionProblem).toBe('site-not-found');
    const after = await review({ source });
    expect(after.value.revision).not.toBe(summary.value.revision);
    expect(after.value.rows).toMatchObject([{ status: 'unchanged', before: { destination: { component: 'Report' } } }]);
    app.save('app.ts', script);
    expect((await review({ source })).value.rows).toEqual([link]);
    expect(readFileSync(path.join(app.root, 'app.html'), 'utf8')).toBe(markup);
    expect(readFileSync(path.join(app.root, 'app.ts'), 'utf8')).toBe(script);

    // Two roots in one selected project compile the same bytes differently.
    // The second registration has a hash URL and no competing id. Re-read
    // through both handles, then shadow only its attribute with a local one.
    const shared = declarations + `
@customAttribute('load') class LocalLoad {}
@route({routes:[{id:'other',path:'reports',component:Report}]})
@customElement({name:'second-app',template}) export class Second {}
new Aurelia().register(StandardConfiguration,RouterConfiguration.customize({useUrlFragmentHash:true})).app({host:document.body, component:Second}).start();`;
    app.save('app.ts', shared);
    const owners = await review({ source });
    expect(owners.value.selected).toMatchObject({
      sites: 1, rows: 2, changed: 1, unchanged: 1, sitesByStatus: { changed: 1, unchanged: 1 },
    });
    expect(owners.text).toContain('Selected: 2 rows, 1 site.');
    const [a, b] = owners.value.rows;
    expect(a!.id).not.toBe(b!.id);
    expect(a!.siteId).toBe(b!.siteId);
    expect(a!.registration).not.toEqual(b!.registration);
    expect(a!.owner).not.toBe(b!.owner);
    const ids = [...owners.text.matchAll(/^rowId=(\S+) siteId=(\S+)$/gm)];
    expect(ids).toHaveLength(2);
    const ownerPage = await review({ siteId: ids[0]![2], page: { size: 1 } });
    expect(ownerPage.value.rows).toEqual([a]);
    expect(ownerPage.value.editReview).toBeNull();
    const next = JSON.parse(ownerPage.text.match(/^Next call: (.+)$/m)![1]!);
    expect((await read<AureliaMcpRouterMigration>(next.name, next.arguments)).value.rows).toEqual([b]);
    expect((await review({ rowId: ids[1]![1] })).value.rows).toEqual([b]);
    app.save('app.ts', shared.replace("name:'second-app',template", "name:'second-app',template,dependencies:[LocalLoad]"));
    const shadow = await review({ source });
    expect(shadow.value.selected).toMatchObject({ rows: 2, sites: 1, changed: 1, notOurs: 1 });
    expect(shadow.value.rows.find(row => row.status === 'not-ours')).toMatchObject({
      before: null, after: null, alternatives: [],
    });

    // At the later pin, disabled href handling leaves this literal alone.
    // This does not disable load or identify a browser URL with a router click.
    app.save('app.html', '<a href="reports">literal</a>\n' + links);
    app.save('app.ts', declarations.replace('StandardConfiguration,RouterConfiguration)',
      "StandardConfiguration,RouterConfiguration.customize({useHref:false,useUrlFragmentHash:true,basePath:'/app/'}))"));
    const both = { kind: 'template', page: { size: 20 } };
    const earlier = await review(both);
    const newer = await review({ ...both, compareTo: corrected });
    expect(newer.value.targetRevision).toBe('a46dfd25650105672933a1769d71f0c33fce3a5c');
    expect(newer.text).toContain(newer.value.targetRevision);
    expect(earlier.value.rows[0]!.after?.href).toBe('/app/#/reports');
    expect(newer.value.rows[0]!.after?.href).toBe('reports');
    expect(newer.value.rows[1]!.after).toEqual(earlier.value.rows[1]!.after);
    expect(newer.value.rows[1]!.after?.href).toBe('/app/#/reports');

    // Abbreviating one example must not erase later, identical sites or
    // escape the ordinary page budget through the text or the next call.
    const long = 'x'.repeat(32_000);
    const pressure = `<a load="${long}">long</a>\n`
      + '<a load="reports">duplicate</a>\n'.repeat(60) + '<au-viewport></au-viewport>';
    app.save('app.html', pressure);
    const bounded = await review({ compareTo: corrected, kind: 'template', page: { size: 999 } });
    expect(bounded.answer.page).toMatchObject({ clamped: true, size: 200, totalRows: 61, byteClamped: true });
    expect(bounded.answer.page!.estimatedRowsJsonBytes!).toBeLessThanOrEqual(64 * 1024);
    expect(bounded.answer.coverage).not.toBe('complete');
    const clipped = bounded.value.rows[0]!;
    expect(clipped.omissions).toContain('text');
    expect(pressure.slice(clipped.source.start, clipped.source.end)).toContain(long);
    expect(bounded.text).toContain('Omitted evidence:');
    expect(JSON.stringify(bounded)).not.toContain(long);
    const follow = bounded.value.nextCall!;
    const continuationPage = await read<AureliaMcpRouterMigration>(follow.name, { ...follow.arguments });
    expect(continuationPage.value.rows[0]!.source.start).toBeGreaterThan(bounded.value.rows.at(-1)!.source.start);
    expect(continuationPage.value.revision).toBe(bounded.value.revision);
  } finally {
    await client.close();
    app.dispose();
  }
}, 180_000);

test('a queued migration preserves its selectors and vetoes route edits during projection', async () => {
  const app = routerReviewApp();
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  try {
    const workspaceRoot = app.root;
    const map = await adapter.workspaceOverview({ workspaceRoot, projectPage: { size: 5 } }, projectDetachedAureliaMcpResponse);
    const projectKey = (map.value.value as SemanticRuntimeSummary).projects[0]!.projectKey;
    const request = {
      workspaceRoot, projectKey, ...proposal, kind: 'template' as 'template' | 'imperative',
      source: { filePath: path.join(workspaceRoot, 'app.html'), start: 3, end: 17 }, page: { size: 1 },
    };
    const pending = adapter.projectConfigurations(request, projectDetachedAureliaMcpResponse);
    request.kind = 'imperative';
    request.source.filePath = path.join(workspaceRoot, 'app.ts');
    const page = (await pending).value.value as AureliaMcpRouterMigration;
    expect(page.rows[0]!.kind).toBe('template');
    const follow = page.nextCall!.arguments;
    expect(follow.kind).toBe('template');
    expect(follow.source).toEqual({ filePath: path.join(workspaceRoot, 'app.html') });
    const next = await adapter.projectConfigurations(follow, projectDetachedAureliaMcpResponse);
    expect(next.value).toMatchObject({ result: 'answered', value: { rows: [{ kind: 'template' }] } });
    await expect(adapter.projectConfigurations({ workspaceRoot, projectKey, ...proposal }, () => {
      app.save('app.ts', declarations.replace("id:'reports'", "id:'records'"));
    })).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE' });
  } finally {
    await adapter.dispose();
    app.dispose();
  }
}, 90_000);
