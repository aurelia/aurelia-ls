import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import {
  SemanticAppQueryKind,
  type SemanticAppDiagnosticsResult,
  type SemanticTemplateCursorInfoResult,
} from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { HtmlElement } from '../src/template/html-ir.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');
const markup = [
  '<!-- 😀 --><textarea id="native">${message}</textarea><title>${message}</title><p>${message}</p>',
  '<textarea repeat.for="message of labels">label: ${message} ${message.length}</textarea>',
  '<title repeat.for="message of labels" if.bind="message">${message}</title>',
  '<textarea>${typo}</textarea><title>${mistake}</title>',
].join('\r\n');

test.each(['installed', 'master-af62886741'])('native interpolation keeps its authored scope under %s', async profile => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  overlay.write(path.join(root, 'src/my-app.ts'), 'export class MyApp { message = 0; labels: string[] = []; }');
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: profile }));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.AppDiagnostics, sourceFile: { filePath: file }, page: { size: 100 },
    }).value as SemanticAppDiagnosticsResult;
    expect(diagnostics.rows.filter(row => row.diagnosticKind === 'missing-expression-member')
      .map(row => markup.slice(row.source?.start, row.source?.end)).sort()).toEqual(['mistake', 'typo']);

    // The local deliberately shadows a numeric component property; a fallback to
    // the root scope would suppress the false positive but lose the actual type.
    const types = [...markup.matchAll(/\$\{message/g)].map(match => {
      const offset = match.index + 3;
      const prefix = markup.slice(0, offset).split('\n');
      const info = app.ask({
        kind: SemanticAppQueryKind.TemplateCursorInfo,
        cursor: { filePath: file, offset, line: prefix.length - 1, character: prefix.at(-1)!.length },
      }).value as SemanticTemplateCursorInfoResult;
      return info.selectedMember?.typeDisplay;
    });
    expect(types).toEqual(['number', 'number', 'number', 'string', 'string', 'string']);

    if (profile !== 'installed') {
      const { compiledTemplate, html } = app.emission.templates.resources
        .find(row => row.compilation.definition.name === 'my-app')!.compilation;
      for (const element of html.nodes) {
        if (!(element instanceof HtmlElement) || (element.tagName !== 'textarea' && element.tagName !== 'title')) continue;
        const text = element.children[0]!.productHandle!;
        const owners = compiledTemplate.compiledTemplates.filter(template => template.compilerReachableNodeProductHandles.includes(text));
        expect(owners).toHaveLength(1);
        expect(owners[0]!.targets.some(target => target.htmlNode?.productHandle === element.productHandle)).toBe(true);
        expect(compiledTemplate.readAllRenderTargets().some(target => target.htmlNode?.productHandle === text)).toBe(false);
      }
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);
