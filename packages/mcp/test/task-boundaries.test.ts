import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticWorkspaceDescriptorForRuntimeOptions, type SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { declarations, links, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import type { MapInput } from '../src/tasks/selection.js';

interface Call<T = Record<string, unknown>> {
  name: string;
  arguments: T;
}

interface Handoffs {
  choices: { projectKey: string; mapCall: Call }[];
  projectsCall: Call;
  nextCall: Call;
  checkCall: Call;
  recheckCall: Call;
  compareCall: Call;
}

interface MapRow {
  projectKey?: string;
  filePath?: string;
  mapCall: Call<MapInput>;
}

test('project selection, checks and rename plans preserve the supplied workspace, not just its root', async () => {
  const app = routerReviewApp();
  const workspaceRoot = app.root;
  const sessions = new SemanticRuntimeSessionRegistry();
  const tools = aureliaTaskOperations(sessions);
  const scope = {
    workspaceRoot,
    projectRootHints: ['hinted'],
    excludedWorkspaceRoots: [path.join(workspaceRoot, 'disabled')],
  };
  const invoke = async ({ name, arguments: args }: Call) => {
    const reply = await tools.find(tool => tool.name === name)!.invoke(args);
    const answer = reply.structuredContent.value as SemanticRuntimeAnswer<Handoffs>;
    const text = reply.content.flatMap(part => part.type === 'text' ? part.text : []).join('\n');
    return { ...answer, text, descriptor: reply.structuredContent.workspaceDescriptor };
  };
  // Do not repair a partial follow-up by copying the boundary from the first request.
  const scoped = async (call: Call) => {
    const response = await invoke(call);
    expect(response.descriptor).toMatchObject({
      workspaceRoot, excludedWorkspaceRoots: scope.excludedWorkspaceRoots,
      projectTopology: { projectRootHints: [path.join(workspaceRoot, 'hinted')] },
    });
    return response;
  };
  try {
    app.save('app.html', '<p>${caption}</p>\n' + links);
    app.save('app.ts', declarations.replace('class App {}', "class App { caption = 'Label' }"));
    app.save('package.json', '{"name":"desk","dependencies":{"@aurelia/runtime-html":"2.0.0-rc.2"}}');
    for (const dir of ['disabled', 'peer']) {
      mkdirSync(path.join(workspaceRoot, dir));
      for (const file of ['app.html', 'app.ts', 'tsconfig.json', 'typings.d.ts']) {
        copyFileSync(path.join(workspaceRoot, file), path.join(workspaceRoot, dir, file));
      }
      app.save(`${dir}/package.json`, JSON.stringify({ name: dir, dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' } }));
    }
    mkdirSync(path.join(workspaceRoot, 'hinted'));
    app.save('hinted/main.ts', 'export const id = 1;');

    // Warm the same physical workspace without the boundary. The excluded app
    // and markerless hinted project trade places; totals alone cannot tell.
    const wide = await invoke({ name: 'aurelia_map', arguments: { workspaceRoot, view: 'projects' } });
    expect(wide.value.choices.map(row => row.projectKey).sort()).toEqual(['desk', 'disabled', 'peer']);
    const rename = { filePath: 'disabled/app.html', offset: 5, newName: 'title' };
    const broad = await invoke({ name: 'aurelia_rename', arguments: { workspaceRoot, ...rename } });
    expect(broad.value).toMatchObject({ projectKey: 'disabled', status: 'available', editCount: 2 });
    const blocked = await scoped({ name: 'aurelia_rename', arguments: { ...scope, ...rename } });
    expect(blocked.selection).toBe('absent');
    expect(blocked.value).not.toHaveProperty('edits');
    expect(blocked.text).toContain(JSON.stringify(blocked.value.projectsCall));
    const projects = await scoped(blocked.value.projectsCall);
    expect(projects.value.choices.map(row => row.projectKey).sort()).toEqual(['desk', 'hinted', 'peer']);
    const first = await scoped({ name: 'aurelia_map', arguments: { ...scope, view: 'projects', page: { size: 1 } } });
    expect(first.text).toContain(JSON.stringify(first.value.nextCall));
    const more = await scoped(first.value.nextCall);
    expect(more.result).toBe('answered');
    expect(more.value.choices[0]!.projectKey).not.toBe(first.value.choices[0]!.projectKey);
    const outsidePage = await invoke({
      name: 'aurelia_map', arguments: { workspaceRoot, view: 'projects', page: first.value.nextCall.arguments.page },
    });
    expect(outsidePage.result).toBe('invalid');

    const choose = await scoped({ name: 'aurelia_check', arguments: scope });
    expect(choose.selection).toBe('ambiguous');
    const map = await scoped(choose.value.choices.find(row => row.projectKey === 'desk')!.mapCall);
    expect((await scoped(map.value.checkCall)).value).toMatchObject({ projectKey: 'desk', rows: [] });
    const baseline = await scoped({ name: 'aurelia_check', arguments: { ...scope, projectKey: 'desk', view: 'baseline' } });
    expect((await scoped(baseline.value.compareCall)).value).toMatchObject({ comparison: 'reported', rows: [] });

    const plan = await scoped({ name: 'aurelia_rename', arguments: { ...scope, ...rename, filePath: 'app.html' } });
    expect(plan.text).toContain(JSON.stringify(plan.value.recheckCall));
    expect((await scoped(plan.value.recheckCall)).value).toMatchObject({ status: 'available', editCount: 2 });
    // The target bytes remain identical. Removing the exclusion must not
    // authorize a plan or comparison against another project selection.
    for (const call of [plan.value.recheckCall, baseline.value.compareCall]) {
      const { excludedWorkspaceRoots: _omit, ...args } = call.arguments;
      const changed = await invoke({ name: call.name, arguments: args });
      if (call.name === 'aurelia_rename') expect(changed.result).toBe('invalid');
      else expect(changed.value).toMatchObject({ comparison: 'unavailable' });
    }
  } finally {
    await sessions.disposeAll().finally(app.dispose);
  }
}, 90_000);

test('project and file pages budget the replayable workspace boundary on every choice', async () => {
  const app = routerReviewApp();
  const workspaceRoot = app.root;
  const sessions = new SemanticRuntimeSessionRegistry();
  const map = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_map')!;
  const hubs = Array.from({ length: 13 }, (_, i) => 'hub-' + String(i + 1).padStart(2, '0'));
  const scope = { workspaceRoot, projectRootHints: hubs, excludedWorkspaceRoots: hubs.map(hub => hub + '/build') };
  try {
    app.save('package.json', '{"name":"desk","dependencies":{"@aurelia/runtime-html":"2.0.0-rc.2"}}');
    for (const hub of hubs) {
      mkdirSync(path.join(workspaceRoot, hub, 'build'), { recursive: true });
      app.save(hub + '/build/package.json', '{"name":"ignored"}');
      app.save(hub + '/main.ts', "export const message = 'local';");
      app.save(hub + '.ts', "export const message = 'shared';");
    }
    const expected = semanticWorkspaceDescriptorForRuntimeOptions(scope);
    for (const view of ['projects', 'files'] as const) {
      const projectKey = view === 'files' ? 'desk' : undefined;
      let page: MapInput | undefined = { ...scope, projectKey, view, page: { size: 12 } };
      const seen = new Set<string>();
      while (page) {
        const { structuredContent } = await map.invoke(page);
        expect(structuredContent.workspaceDescriptor).toEqual(expected);
        // Check the whole structured body, not the pre-projection rows.
        // This is a fixed fixture budget, not a universal client limit.
        const body = JSON.stringify(structuredContent).replaceAll(JSON.stringify(workspaceRoot).slice(1, -1), 'C:/work/front-desk');
        expect(Buffer.byteLength(body)).toBeLessThan(12_000);
        const { result, value } = structuredContent.value as SemanticRuntimeAnswer<{
          choices: MapRow[]; rows: MapRow[]; nextCall: Call<MapInput> | null;
        }>;
        expect(result).toBe('answered');
        const rows = view === 'files' ? value.rows : value.choices;
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          const key = row.filePath ?? row.projectKey!;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
          expect(row.mapCall.name).toBe(map.name);
          const input = row.mapCall.arguments;
          expect(map.inputSchema.parse(input)).toEqual(input);
          expect(semanticWorkspaceDescriptorForRuntimeOptions(input)).toEqual(expected);
          expect(input.projectKey).toBe(projectKey ?? row.projectKey);
          expect(input.filePath).toBe(row.filePath);
        }
        if (value.nextCall) expect(value.nextCall.name).toBe(map.name);
        page = value.nextCall?.arguments;
      }
      if (view === 'projects') expect([...seen].sort()).toEqual(['desk', ...hubs]);
      else expect([...seen].filter(file => file.startsWith('hub-')).sort()).toEqual(hubs.map(hub => hub + '.ts'));
    }
  } finally {
    await sessions.disposeAll().finally(app.dispose);
  }
}, 90_000);
