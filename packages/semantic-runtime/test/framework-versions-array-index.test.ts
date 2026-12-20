import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.html');
const entry = path.join(root, 'src/app.ts');

test('compare losing the first index listener separately from count delivery and writing past the end', async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(entry, readFileSync(entry, 'utf8').replace('message =', `
    open = true;
    front = [{ label: 'A' }];
    trips = [{ destination: 'North' }];
    labels = ['a'];
    other = { rows: ['visible'] };
    editing = ['a'];
    fake = { 0: 'not an array', length: 1 };
    index = 0;
    lanes = ['Zuid', 'Zuid', 'Noord'];
    weights = [3, 5];
    get nextStop() { return this.lanes.indexOf('Zuid', 1); }
    get kilograms() { return this.weights.reduce((total, item) => total + item); }
    message =`));
  const html = [
    '<p>${nextStop} ${kilograms}</p>',
    '<section if.bind="open"><input value.two-way="front[0].label"><output>${front.length}</output></section>',
    '<p if.bind="open">${trips[0].destination}</p>',
    '<i show.bind="open">${labels[0]}</i>',
    '<p>${open ? other.rows[1] : message}</p>',
    '<input value.from-view="editing[3]">',
    '<button click.trigger="editing.length = 5">Grow</button>',
    '<input value.bind="editing[0]">',
    '<output if.bind="open">${message[0]} ${fake[0]} ${front[index].label}</output>',
    '<input if.bind="open" value.one-time="editing[2]">',
    '<button click.trigger="editing[4]">Read</button>',
  ].join('\n');
  sources.write(file, html);
  sources.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
      const sites = (id: string) => review.rows
        .filter(row => row.rule === id && row.source?.filePath === file)
        .map(row => [html.slice(row.source!.start, row.source!.end), row.status]).sort();
      const indexed = compareTo === FREEZE_PROFILE ? 'unchanged' : 'changed';
      const assigned = compareTo.startsWith('2.0.') ? 'changed' : 'unchanged';
      expect(review.rows.filter(row => row.rule === 'observed-array-arguments' && row.source)
        .map(row => row.status)).toEqual([indexed, indexed]);
      expect(sites('array-index-resubscribe')).toEqual([
        ['front[0]', indexed], ['other.rows[1]', indexed], ['trips[0]', indexed],
      ]);
      expect(sites('collection-count-resubscribe')).toEqual([
        ['front.length', compareTo === '2.0.0-rc.2' ? 'changed' : 'unchanged'],
      ]);
      expect(sites('array-assignment-growth')).toEqual([['editing.length', assigned], ['editing[3]', assigned]]);
    }
    sources.write(file, html + '<aside>${front[0].label} ${trips[1].destination}</aside>');
    const review = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.2' }).value;
    const remaining = review.changes.filter(row => row.rule === 'array-index-resubscribe');
    expect(remaining.map(row => html.slice(row.start, row.end)).sort()).toEqual(['other.rows[1]', 'trips[0]']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
