import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const filePath = 'src/my-app.html';
const template = path.join(root, filePath);

async function form(markup: string, model: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), `
    import { bindable, customElement, valueConverter } from 'aurelia';
    import template from './my-app.html';
    ${model}`);
  overlay.write(template, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  return {
    async open(text = markup) {
      overlay.write(template, text);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const rows = app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath }, page: { size: 100 } }).value.rows;
      return { app, rows };
    },
    runtime,
  };
}

test('a previous two-way child can change a later read, not the declared type a form field accepts', async () => {
  const text = '<select value.bind="priority"><option value="1">One</option></select>';
  const flag = '<input type="checkbox" checked.bind="priority">';
  const child = '<other-card value.two-way="priority"></other-card>';
  const markup = [text, flag, child, text, flag].join('\n');
  const f = await form(markup, `
    @customElement({ name: 'other-card', template: '' }) class Other { @bindable value = false; }
    @customElement({ name: 'my-app', dependencies: [Other], template }) export class MyApp { priority = ''; }`);
  try {
    for (const html of [markup, markup.replace(child, ''), markup]) {
      const { app, rows } = await f.open(html);
      const writes = rows.filter(row => row.diagnosticKind === 'binding-source-assignment-strictness');
      const lines = (offset: number) => html.slice(0, offset).split('\n').length;
      expect(writes.map(row => lines(row.source!.start!)).sort()).toEqual(html === markup ? [2, 3, 5] : [2, 5]);
      const last = app.bindingDataFlows({ size: 100 }).value.rows.find(row =>
        row.sourceName === 'priority' && lines(row.source!.start!) === 5);
      expect(last).toMatchObject({
        sourceType: html === markup ? 'boolean' : 'string',
        sourceAssignmentTargetType: 'string', targetToSourceValueType: 'boolean', targetToSourceAssignable: false,
      });
    }
  } finally { f.runtime.retireWorkspaceIncarnation(); }
}, 60_000);
