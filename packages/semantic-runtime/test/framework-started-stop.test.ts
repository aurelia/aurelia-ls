import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkProfile } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const code = `import AppBuilder from 'aurelia';
import * as html from '@aurelia/runtime-html';
import { App } from './app';

const host = document.createElement('main');
const au = new html.Aurelia().register(html.StandardConfiguration);
au.app({ host, component: App });
let stopped: void | Promise<void>;
host.addEventListener('au-started', function (e) {
  stopped = (e as CustomEvent<html.Aurelia>).detail.stop(true);
});
const other = document.createElement('main');
const second = AppBuilder.register().app({ host: other, component: App });
other.addEventListener('au-started', () => queueMicrotask(() => second.stop(true)));
const third = AppBuilder.app({ host: document.body, component: App });
document.body.addEventListener('au-started', async () => { await third.stop(); });
host.addEventListener('au-started', () => au.stop(false));
host.addEventListener('au-started', (event: CustomEvent<html.Aurelia>) => {
  const request = () => { stopped = event.detail.stop(true); };
  if (host.hidden) queueMicrotask(request);
  else request();
});
void au.start();

host.addEventListener('au-stopped', () => au.stop());
other.addEventListener('au-started', () => au.stop());
host.addEventListener('au-started', () => setTimeout(() => au.stop(), 0));
host.addEventListener('au-started', () => { const late = () => au.stop(); setTimeout(late, 0); });
host.addEventListener('au-started', async () => { await Promise.resolve(); au.stop(); });
host.addEventListener('au-started', () => { const au = { stop() {} }; au.stop(); });
host.addEventListener('au-started', () => { const queueMicrotask = setTimeout; queueMicrotask(() => au.stop()); });
host.addEventListener('au-started', () => queueMicrotask(() => queueMicrotask(() => au.stop())));
const notAnApp = document.createElement('dialog');
notAnApp.addEventListener('au-started', (e: any) => e.detail.stop(true));
const invalid = html.Aurelia.app({ host: notAnApp, component: App });
notAnApp.addEventListener('au-started', () => invalid.stop());
function impostor(au: html.Aurelia) {
  au.app({ host: notAnApp, component: App });
  notAnApp.addEventListener('au-started', () => au.stop());
}
void au.stop(true);`;

test('compare the first stop from the matching app host, not every shutdown or deferred callback', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const file = path.join(workspaceRoot, 'src/main.ts');
  const config = path.join(workspaceRoot, 'aurelia.project.json');
  const overlay = new MutableProjectSourceOverlay(new Map([[file, code]]));
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: SemanticFrameworkProfile) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows
        .filter(row => row.rule === 'stop-from-started' && row.source)
        .sort((a, b) => a.source!.start - b.source!.start);
    const forward = review(CANDIDATE_PROFILE);
    const expected = ['detail.', 'second.', 'third.', 'au.', 'event.detail.']
      .map(prefix => code.indexOf(prefix + 'stop') + prefix.length);
    expect(forward.map(row => row.source)).toEqual(expected.map(start => ({ filePath: file, start, end: start + 4 })));
    for (const row of forward) {
      expect(row.status).toBe('changed');
      expect(row.before).toContain('before start settles');
      expect(row.after).toContain('queues teardown');
    }
    const freeze = review(FREEZE_PROFILE);
    expect(freeze.map(row => row.status)).toEqual(forward.map(() => 'changed'));
    expect(freeze[0]!.after).toContain('pending');
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: CANDIDATE_PROFILE }));
    for (const rc of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      expect(review(rc).map(row => [row.status, row.before, row.after]))
        .toEqual(forward.map(row => ['changed', row.after, row.before]));
    }
    expect(review(FREEZE_PROFILE)[0]!.after).toBe(freeze[0]!.after);
    expect(review(CANDIDATE_PROFILE).map(row => row.status)).toEqual(forward.map(() => 'unchanged'));
    expect(review('redesign-2595-a46dfd2565')).toEqual([]);
    const changed = code.replace('au.app({ host,', "au.app({ host: document.createElement('main'),");
    overlay.write(file, changed);
    expect(review('installed').map(row => row.source!.start))
      .toEqual(expected.slice(1, 3).map(n => n + changed.length - code.length));
    overlay.write(file, code);
    expect(review('installed').map(row => row.source!.start)).toEqual(expected);
    overlay.write(path.join(workspaceRoot, 'package.json'), JSON.stringify({
      name: 'review-preview-request', type: 'module', dependencies: { aurelia: 'https://pkg.pr.new/aurelia@sample' },
    }));
    expect(review('installed').map(row => row.status)).toEqual(forward.map(() => 'unknown'));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 120_000);
