import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.html');
const entry = path.join(root, 'src/app.ts');
const rule = 'collection-count-resubscribe';

test('review disappearing count reads, not every length/size or a listener retained outside the branch', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, readFileSync(entry, 'utf8').replace('message =', `
    open = true;
    rows = [1, 2];
    live = ['a', 'b'];
    prices = new Map([[1, 10], [2, 20]]);
    selected = new Set([1, 2]);
    other = { rows: [1, 2] };
    fake = { size: 2, length: 2 };
    hidden = [1];
    constant = [1];
    count = [1];
    reviews = [1, 2];
    get total() { return this.reviews.length; }
    get persistent() { return this.live.length; }
    get temporary() { return this.reviews.slice(1).length; }
    message =`));
  const markup = [
    '<output if.bind="open">${rows.length}/${prices.size}/${selected.size}</output>',
    '<input if.bind="open" value.bind="count.length">',
    '<output if.bind="open">${total} ${persistent} ${temporary}</output>',
    '<b>${open ? other.rows.length : 0}</b>',
    '<b if.bind="open">${message.length} ${fake.size} ${fake.length}</b>',
    '<span show.bind="open">${hidden.length}</span>',
    '<aside if.bind="open">${live.length}</aside>',
    '<aside>${live.length}</aside>',
    '<p if.bind="true">${constant.length}</p>',
    '<input if.bind="open" value.one-time="constant.length">',
    '<button click.trigger="rows.length">Once</button>',
  ].join('\n');
  overlay.write(file, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    const expected = ['rows.length', 'prices.size', 'selected.size', 'count.length', 'other.rows.length', 'total'].sort();
    const check = (compareTo: '2.0.0-rc.0' | '2.0.0-rc.1' | '2.0.0-rc.2' | typeof FREEZE_PROFILE) => {
      const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
      return review.rows.filter(row => row.rule === rule && row.source);
    };
    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const) {
      const sites = check(target);
      expect(sites.map(row => markup.slice(row.source!.start, row.source!.end)).sort()).toEqual(expected);
      expect(sites.every(row => row.status === (target === '2.0.0-rc.2' ? 'unchanged' : 'changed'))).toBe(true);
      expect(sites.every(row => row.before?.includes('last listener'))).toBe(true);
    }
    const sibling = '<aside>${rows.length}</aside>';
    overlay.write(file, markup + sibling);
    const remaining = check('2.0.0-rc.1').map(row => markup.slice(row.source!.start, row.source!.end)).sort();
    expect(remaining).toEqual(expected.filter(read => read !== 'rows.length'));
    overlay.write(file, markup);
    expect(check('2.0.0-rc.1')).toHaveLength(expected.length);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
