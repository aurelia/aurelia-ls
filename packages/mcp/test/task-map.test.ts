import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

function client(workspaceRoot: string) {
  const sessions = new SemanticRuntimeSessionRegistry();
  const tools = aureliaTaskOperations(sessions);
  const call = async (name: string, args: object = {}) => {
    const result = await tools.find(tool => tool.name === name)!.invoke({ workspaceRoot, ...args });
    const text = result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
    return { text, answer: result.structuredContent.value };
  };
  return {
    call, dispose: () => sessions.disposeAll(),
    map: (args: object = {}) => call('aurelia_map', args),
  };
}

function follow(text: string, kind: string) {
  return JSON.parse(text.split('\n').find(line => line.startsWith(kind + ' call: '))!.slice(kind.length + 7));
}

test.each([true, false])('a blocked task can reach project 13 (first row is an app: %s)', async firstApp => {
  const seed = routerReviewApp();
  const root = mkdtempSync(path.join(tmpdir(), 'map-projects-'));
  const api = client(root);
  try {
    for (let i = 1; i <= 13; i++) {
      const name = 'wing-' + String(i).padStart(2, '0');
      const dir = path.join(root, name);
      cpSync(seed.root, dir, { recursive: true });
      const plain = i === 1 && !firstApp;
      if (plain) writeFileSync(path.join(dir, 'app.ts'), 'export const util = 1;');
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
        name, dependencies: plain ? {} : { '@aurelia/runtime-html': '2.0.0-rc.2' },
      }));
    }
    const blocked = await api.call('aurelia_check', { page: { size: 0, cursor: 'not-a-project-page' } });
    expect(blocked.text).toContain('aurelia_check was not run');
    const next = follow(blocked.text, 'Next');
    expect(blocked.text.indexOf('Next call:')).toBeLessThan(blocked.text.indexOf('Project:'));
    expect(next.name).toBe('aurelia_map');
    expect(next.arguments.page.cursor).not.toContain('not-a-project-page');
    expect(blocked.answer).toMatchObject({
      selection: 'ambiguous', page: { totalRows: 13, returnedRows: 12 },
      value: { appCandidates: firstApp ? 13 : 12, more: true, nextCall: next },
    });
    const last = await api.call(next.name, next.arguments);
    const open = follow(last.text, 'Map');
    expect(last.answer).toMatchObject({
      page: { totalRows: 13, returnedRows: 1 },
      value: { choices: [{ projectKey: 'wing-13', mapCall: open }], nextCall: null, more: false },
    });
    expect(last.text).not.toContain('Next call:');
    const project = await api.call(open.name, open.arguments);
    expect(project.answer).toMatchObject({ value: { projectKey: 'wing-13', view: 'features' } });
    expect(project.text).toContain('wing-13/app.html');
    expect(project.text).not.toContain('wing-12/');
    const zero = await api.map({ view: 'projects', page: { size: 0 } });
    const start = follow(zero.text, 'Next');
    expect(start.arguments.page.size).toBeGreaterThan(0);
    expect(zero.answer).toMatchObject({ page: { returnedRows: 0, totalRows: 13 }, value: { choices: [], nextCall: start } });
    expect((await api.call(start.name, start.arguments)).text).toContain('wing-01');
  } finally {
    await api.dispose();
    seed.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test('file maps and project browsing preserve the exact scope of the next task', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  try {
    const files = await api.map({ view: 'files', page: { size: 1 } });
    const show = follow(files.text, 'Map');
    const again = follow(files.text, 'Next');
    expect(files.answer).toMatchObject({ value: { rows: [{ filePath: 'app.html', mapCall: show }], nextCall: again } });
    const second = await api.call(again.name, again.arguments);
    expect(second.text).toContain('app.ts');
    const feature = await api.call(show.name, show.arguments);
    const check = follow(feature.text, 'Check');
    expect(check.arguments.filePath).toBe(path.join(app.root, 'app.html'));
    expect(feature.answer).toMatchObject({ value: {
      role: 'template', rows: expect.arrayContaining([expect.objectContaining({
        elementName: 'router-app', template: 'app.html', registration: 'app.ts', declaration: 'app.ts',
      })]), checkCall: check,
    } });
    expect((await api.call(check.name, check.arguments)).answer).toMatchObject({ result: 'answered' });
    expect((await api.map({ filePath: 'app.html', projectKey: 'different' })).answer)
      .toMatchObject({ selection: 'absent' });
    expect((await api.map({ filePath: 'absent.html' })).answer).toMatchObject({ selection: 'absent' });
    expect((await api.map({ view: 'features', page: again.arguments.page })).answer)
      .toMatchObject({ result: 'invalid', value: { nextCall: null } });
  } finally {
    await api.dispose();
    app.dispose();
  }
}, 90_000);
