import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticAppQueryKind, type SemanticTemplateSemanticTokensResult,
} from '../src/index.js';

test('inferred source reads do not repaint a bindable, including inside a multi-binding', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const view = path.join(root, 'src/app.html');
  const script = path.join(root, 'src/app.ts');
  const model = `import { bindable, customAttribute, customElement } from 'aurelia';
    import template from './app.html';
    @customAttribute('hint') class Hint { @bindable tone = ''; @bindable otherText = ''; }
    @customElement({ name: 'child-box', template: '' }) class Child { @bindable otherText = ''; }
    @customElement({ name: 'app-root', template, dependencies: [Hint, Child] })
    export class App { tone = 'warm'; theme = 'dark'; otherText = ''; value = ''; }`;
  const implicit = [
    '<div hint="tone.bind:; other-text.bind: theme"></div>',
    '<child-box other-text.bind></child-box>',
    '<input value.bind><p>${tone}</p>',
  ].join('\r\n');
  const files = new Map([[view, implicit], [script, model]]);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
    })),
  });
  const explicit = implicit.replace('tone.bind:;', 'tone.bind: tone;').replace('other-text.bind>', 'other-text.bind="otherText">');
  try {
    for (const markup of [implicit, explicit, implicit]) {
      files.set(view, markup);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
      for (const detail of ['compact', 'handles'] as const) {
        const answer = app.ask({
          kind: SemanticAppQueryKind.TemplateSemanticTokens, sourceFile: { filePath: view }, detail, page: { size: 100 },
        });
        expect(answer.result).toBe('answered');
        const { rows } = answer.value as SemanticTemplateSemanticTokensResult;
        const paints = rows.map(row => [markup.slice(row.source!.start!, row.source!.end!), row.tokenType]);
        expect(paints.filter(([text]) => text === 'tone')).toEqual([
          ['tone', 'aureliaBindable'],
          ...(markup === explicit ? [['tone', 'variable']] : []),
          ['tone', 'variable'],
        ]);
        expect(paints.filter(([text]) => text === 'other-text')).toEqual([
          ['other-text', 'aureliaBindable'], ['other-text', 'aureliaBindable'],
        ]);
        expect(paints.filter(([text]) => text === 'otherText')).toEqual(markup === explicit ? [['otherText', 'variable']] : []);
        expect(paints).toContainEqual(['theme', 'variable']);
        expect(paints).toContainEqual(['value', 'variable']);
        expect(paints.filter(([, type]) => type === 'aureliaCommand')).toHaveLength(4);
        for (let i = 1; i < rows.length; i++) expect(rows[i]!.source!.start).toBeGreaterThanOrEqual(rows[i - 1]!.source!.end!);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
