import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkProfile } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const code = `import { computed as track } from '@aurelia/runtime';
import * as au from 'aurelia';
import type { computed as typeOnly } from 'aurelia';
declare const options: object, wrap: any;
class Entry {
  saved = '';
  @track() get caption() { return this.saved; }
  set caption(v: string) { this.saved = v.trim(); }
  set heading(v: string) { this.saved = v; }
  @au.computed({ flush: 'sync' }) get heading() { return this.saved; }
}
export class App extends Entry {}
class Locked extends Entry {
  @track() override get caption() { return this.saved; }
  @track({}) get readOnly() { return this.saved; }
}
class Controls extends Entry {
  @track('saved') get explicit() { return this.saved; }
  set explicit(v: string) { this.saved = v; }
  @track({ deps: [] }) get empty() { return this.saved; }
  set empty(v: string) { this.saved = v; }
  get plain() { return this.saved; }
  set plain(v: string) { this.saved = v; }
  @track({ ...options }) get spread() { return this.saved; }
  set spread(v: string) { this.saved = v; }
  @wrap @track() get wrapped() { return this.saved; }
  set wrapped(v: string) { this.saved = v; }
  @typeOnly() get type() { return this.saved; }
  set type(v: string) { this.saved = v; }
  @track() static get other() { return ''; }
  static set other(v: string) {}
}
function local(track: any) {
  class Unrelated { @track() get label() { return ''; } set label(v: string) {} }
}`;

test('compare paired computed writes separately from observed reads, including the RC.0 accessor path', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const file = path.join(workspaceRoot, 'src/app.ts');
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
        .filter(row => row.rule === 'computed-setter-lookup' && row.source)
        .sort((a, b) => a.source!.start - b.source!.start);
    const forward = review(CANDIDATE_PROFILE);
    expect(forward.map(row => [row.source!.filePath, row.source!.start, row.source!.end, row.status])).toEqual(
      ['caption', 'heading', 'spread', 'wrapped'].map((name, i) => {
        const start = code.indexOf('get ' + name) + 4;
        return [file, start, start + name.length, i < 2 ? 'changed' : 'unknown'];
      }));
    expect(forward[0]!.before).toContain('stale');
    expect(forward[1]!.before).toContain('AUR0221');
    expect(forward[0]!.after).toContain('preserves the matching setter');
    expect(forward[1]!.after).toBe(forward[0]!.after);

    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: CANDIDATE_PROFILE }));
    for (const rc of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      const reverse = review(rc);
      expect(reverse.map(row => row.status)).toEqual([
        'changed', rc === '2.0.0-rc.0' ? 'unchanged' : 'changed', 'unknown', 'unknown',
      ]);
      expect(reverse[0]!.after).toBe(forward[0]!.before);
      expect(reverse[1]!.after).toBe(rc === '2.0.0-rc.0' ? forward[1]!.after : forward[1]!.before);
    }
    const freeze = review(FREEZE_PROFILE);
    expect(freeze.slice(0, 2).map(row => row.after)).toEqual([forward[1]!.before, forward[1]!.before]);
    expect(review(CANDIDATE_PROFILE).map(row => row.status)).toEqual(['unchanged', 'unchanged', 'unknown', 'unknown']);
    overlay.write(file, code.replace('set caption', 'set renamed'));
    expect(review('installed').map(row => row.status)).toEqual(['changed', 'unknown', 'unknown']);
    overlay.write(file, code);
    expect(review('installed').map(row => row.after)).toEqual(forward.map(row => row.before));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 120_000);
