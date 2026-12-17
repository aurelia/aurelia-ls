import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const rule = 'router.containerless-viewport';
const markup = '<p>Order 🧾</p><au-viewport containerless></au-viewport>';
const zero = '2.0.0-rc.0';
const one = '2.0.0-rc.1';
const two = '2.0.0-rc.2';

// In the published router-containerless.spec.ts case (#2413), the initial
// route already needs a working mount. There need not be a link to inspect.
const source = declarations.replace("path:'archive'", "path:''");

test('the viewport insertion point changes at RC.2, not with a containerless routed component', async () => {
  const app = routerReviewApp();
  app.save('app.ts', source.replace("template:'Archive'", "template:'Archive',containerless:true"));
  app.save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: typeof zero | typeof one | typeof two) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows
        .filter(row => row.rule === rule && row.source != null);
    const start = markup.indexOf('containerless');
    for (const target of [zero, one] as const) {
      expect(review(target)).toMatchObject([{
        status: 'changed', area: 'routing', before: expect.stringContaining('render location'),
        after: expect.stringContaining('can fail'),
        source: { filePath: path.join(app.root, 'app.html'), start, end: start + 'containerless'.length },
      }]);
    }
    expect(review(two)).toMatchObject([{ status: 'unchanged' }]);
    app.save('app.html', markup.replace(' containerless', ''));
    expect(review(one)).toEqual([]);
    app.save('app.html', markup);
    expect(review(one)).toMatchObject([{ status: 'changed' }]);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('the compiler-selected viewport counts through as-element; a local namesake does not', async () => {
  const app = routerReviewApp();
  const host = '<div as-element="au-viewport" containerless></div>';
  app.save('app.html', host);
  app.save('app.ts', source);
  app.save('package.json', JSON.stringify({ private: true, dependencies: { '@aurelia/router': two } }));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const read = () => runtime.frameworkReport({ projectKey, compareTo: one }).value;
    const report = read();
    expect(report.changes.filter(row => row.rule === rule)).toMatchObject([{
      before: expect.stringContaining('render location'), after: expect.stringContaining('can fail'),
      start: host.indexOf('containerless'),
    }]);
    app.save('app.ts', source
      .replace('@route(', "@customElement({name:'au-viewport',template:'LOCAL'}) class Local {}\n@route(")
      .replace("name:'router-app', template", "name:'router-app', dependencies:[Local], template"));
    const shadowed = read();
    expect(shadowed.active.observations.filter(row => row.rule === rule)).toEqual([]);
    expect(shadowed.proposed?.observations.filter(row => row.rule === rule)).toEqual([]);

    app.save('app.ts', source);
    app.save('package.json', JSON.stringify({
      private: true, dependencies: { '@aurelia/router': 'https://pkg.pr.new/@aurelia/router@2595' },
    }));
    const preview = read();
    expect(preview.active.observations.filter(row => row.rule === rule)).toMatchObject([{
      state: 'unknown', message: expect.stringContaining('preview'),
    }]);
    expect(preview.changes.filter(row => row.rule === rule)).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
