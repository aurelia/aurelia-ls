import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { routerReviewApp } from './support/router-review-app.js';
import {
  createSemanticRuntime,
  NodeSemanticRuntimeProjectInputHost,
  SemanticAppQueryKind,
  SemanticRuntimeProjectInputAuthority,
} from '../src/index.js';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const pressureRoot = path.join(packageRoot, 'fixtures/pressure');

describe('template rename candidates', () => {
  test('refuses a partial member migration and preserves every unresolved location', async () => {
    const root = path.join(pressureRoot, 'template-typechecking-corpus');
    const filePath = path.join(root, 'src/read-expressions.html');
    const text = await readFile(filePath, 'utf8');
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey: 'template-rename-unresolved-candidates',
    });
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRename,
      sourceFilePath: filePath,
      cursor: cursorInside(text, filePath, '${definiteItem.label}', 'label'),
      newName: 'caption',
      analysisDepth: 'binding-observation',
      diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true,
      appRetention: 'retain-app',
    });

    const plan = answer.value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('not-available');
    expect(plan.reason).toBe('shared-template-targets');
    expect(answer.coverage).toBe('open');
    expect(plan.edits).toEqual([]);
    // The three unguarded nullable reads can also consume CorpusItem.label.
    // Narrowed reads, such as the one inside if.bind, are not candidates.
    expect(plan.candidateRows).toHaveLength(5);
    expect(plan.candidateRows.map((row) => row.candidateReason))
      .toEqual(['target-open', 'target-open', 'target-open', 'target-open', 'target-open']);
    const expectedStarts = [
      tokenStart(text, '${maybeItem?.label}', 'label'),
      tokenStart(text, '${maybeItem.label}', 'label'),
      tokenStart(text, '${unknownValue.label}', 'label', 1),
      tokenStart(text, '${unknownValue.label}', 'label', 2),
      tokenStart(text, '${maybeItem?.label ?? fallbackLabel}', 'label'),
    ];
    expect(plan.candidateRows.map((row) => row.source?.start)).toEqual(expectedStarts);
    for (const row of plan.candidateRows) {
      expect(row.source?.path?.replace(/\\/gu, '/')).toBe('src/read-expressions.html');
      expect(row.source?.end).toBe((row.source?.start ?? 0) + 'label'.length);
      expect(text.slice(row.source?.start ?? 0, row.source?.end ?? 0)).toBe('label');
    }
  }, 60_000);

  test('a nullable reader is not absent, even when it is the only template consumer', async () => {
    const fixture = routerReviewApp();
    const model = 'export interface Row { label: string } export interface Receipt { label: string }';
    fixture.save('model.ts', model);
    fixture.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import type { Row } from './model';
import template from './app.html';
@customElement({ name: 'row-app', template })
export class App { definite!: Row; maybe: Row | null = null; unknownValue: unknown; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
    try {
      const script = {
        kind: SemanticAppQueryKind.TemplateRenameFromTypeScript, retainDormantListeners: true,
        cursor: cursorInside(model, 'model.ts', 'Row { label', 'label'),
      } as const;
      const definite = '${definite.label}';
      const optional = '${maybe?.label}';
      const direct = '${maybe.label}';
      const unknown = '${unknownValue.label}';
      for (const [html, candidates, reason] of [
        [optional, [optional], 'shared-template-targets'],
        [direct, [direct], 'shared-template-targets'],
        [[definite, optional, direct].join(' '), [optional, direct], 'shared-template-targets'],
        [[definite, unknown].join(' '), [unknown], 'unresolved-candidates'],
      ] as const) {
        fixture.save('app.html', html);
        const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
        const template = { kind: SemanticAppQueryKind.TemplateRename, cursor: cursorInside(html, 'app.html', html, 'label') } as const;
        const candidateRows = candidates.map(marker => {
          const start = tokenStart(html, marker, 'label');
          return { candidateReason: 'target-open', source: { path: 'app.html', start, end: start + 'label'.length } };
        });
        for (const newName of [undefined, 'caption']) {
          for (const query of [script, template]) {
            expect(app.ask({ ...query, newName }), html).toMatchObject({
              result: 'answered', coverage: 'open', value: { status: 'not-available', reason, edits: [], candidateRows },
            });
          }
          if (reason === 'shared-template-targets') {
            expect(app.ask({ ...script, cursor: cursorInside(model, 'model.ts', 'Receipt { label', 'label'), newName }))
              .toMatchObject({ value: { reason: 'no-aurelia-references', edits: [], candidateRows: [] } });
          }
        }
      }
    } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
  }, 60_000);

  test('does not fall through natively when TypeScript has only unresolved Aurelia candidates', async () => {
    const root = path.join(pressureRoot, 'template-typechecking-corpus');
    const filePath = path.join(root, 'src/model.ts');
    const text = await readFile(filePath, 'utf8');
    const pairStart = text.indexOf('export interface CorpusPair');
    const labelStart = text.indexOf('label', pairStart);
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey: 'typescript-rename-unresolved-candidates-only',
    });
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRenameFromTypeScript,
      sourceFilePath: filePath,
      cursor: {
        filePath,
        offset: labelStart + 1,
        line: 0,
        character: 0,
      },
      newName: 'caption',
      analysisDepth: 'binding-observation',
      diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true,
      appRetention: 'retain-app',
    });

    const plan = answer.value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('not-available');
    expect(plan.reason).toBe('unresolved-candidates');
    expect(plan.templateReferenceCount).toBe(0);
    expect(plan.typeScriptReferenceCount).toBe(2);
    expect(plan.edits).toEqual([]);
    // Both open reads remain. The two payload labels also supply the
    // method's CorpusPair member, even where an unrelated count is invalid.
    const markup = await readFile(path.join(root, 'src/read-expressions.html'), 'utf8');
    expect(plan.candidateRows.map(row => row.source?.start)).toEqual([
      tokenStart(markup, '${unknownValue.label}', 'label', 1),
      tokenStart(markup, '${unknownValue.label}', 'label', 2),
      tokenStart(markup, 'acceptPair({ label:', 'label', 1),
      tokenStart(markup, 'acceptPair({ label:', 'label', 2),
    ]);
    expect(plan.candidateRows.map(row => markup.slice(row.source?.start ?? 0, row.source?.end ?? 0))).toEqual([
      'label', 'label', 'label', 'label',
    ]);
    expect(plan.candidateRows.every((row) => row.candidateReason === 'target-open')).toBe(true);
  }, 60_000);

  test('does not promote a closed same-spelling state member into a root-member candidate', async () => {
    const root = path.join(pressureRoot, 'template-overlay-state-binding-scope');
    const filePath = path.join(root, 'src/app.html');
    const text = await readFile(filePath, 'utf8');
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey: 'template-rename-closed-collision',
    });
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRename,
      sourceFilePath: filePath,
      cursor: cursorInside(text, filePath, '$parent.title', 'title'),
      newName: 'hostTitle',
      analysisDepth: 'binding-observation',
      diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true,
      appRetention: 'retain-app',
    });

    const plan = answer.value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('available');
    expect(answer.coverage).toBe('complete');
    expect(plan.candidateRows).toEqual([]);
    const stateOwnedStart = tokenStart(text, 'title & state', 'title');
    expect(plan.edits.some((edit) =>
      edit.source?.path?.replace(/\\/gu, '/') === 'src/app.html'
      && edit.source.start === stateOwnedStart
    )).toBe(false);
  }, 60_000);

  test('keeps equal bindable aliases partitioned by their resolved resource identity', async () => {
    const root = path.join(pressureRoot, 'aliased-bindable-surfaces');
    const filePath = path.join(root, 'src/app.html');
    const text = await readFile(filePath, 'utf8');
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey: 'template-rename-bindable-alias-collision',
    });
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRename,
      sourceFilePath: filePath,
      cursor: cursorInside(
        text,
        filePath,
        'display-label.bind="aliasLabel"',
        'display-label',
      ),
      newName: 'headline-label',
      analysisDepth: 'binding-observation',
      diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true,
      appRetention: 'retain-app',
    });

    const plan = answer.value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('available');
    expect(answer.coverage).toBe('complete');
    expect(plan.candidateRows).toEqual([]);
    expect(plan.edits).toHaveLength(2);
    expect(plan.edits.some((edit) =>
      edit.source?.path?.replace(/\\/gu, '/') === 'src/display-hint.ts'
    )).toBe(false);
  }, 60_000);

  test('checks new implicit bindable callbacks on the selected component', async () => {
    const root = path.join(pressureRoot, 'aliased-bindable-surfaces');
    const htmlPath = path.join(root, 'src/app.html');
    const tsPath = path.join(root, 'src/product-card.ts');
    const html = await readFile(htmlPath, 'utf8');
    const component = await readFile(tsPath, 'utf8');
    for (const explicit of [false, true]) {
      const source = component.replace("@bindable title = '';",
        `${explicit ? "@bindable({ callback: 'selectedHandler' })" : '@bindable'} title = '';\n  selectedHandler() {}\n  headlineChanged() {}`);
      const runtime = await createSemanticRuntime({
        workspaceRoot: root,
        projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
          readFile: file => path.resolve(file) === tsPath ? source : undefined,
          fileExists: file => path.resolve(file) === tsPath ? true : undefined,
        })),
      });
      try {
        for (const [kind, filePath, cursor] of [
          [SemanticAppQueryKind.TemplateRename, htmlPath, cursorInside(html, htmlPath, 'title.bind', 'title')],
          [SemanticAppQueryKind.TemplateRenameFromTypeScript, tsPath, cursorInside(source, tsPath, "title = ''", 'title')],
        ] as const) {
          const answer = await runtime.answerAppQuery({
            kind, sourceFilePath: filePath, cursor, newName: 'headline',
            analysisDepth: 'binding-observation', appRetention: 'retain-app',
          });
          const plan = answer.value as SemanticTemplateRenameResult;
          expect(plan.status).toBe(explicit ? 'available' : 'not-available');
          if (!explicit) {
            expect(plan.reason).toBe('name-conflict');
            expect(plan.displayText).toContain('headlineChanged');
            expect(plan.edits).toEqual([]);
          }
        }
      } finally {
        runtime.retireWorkspaceIncarnation();
      }
    }
  }, 60_000);

  test('renames only the selected exact converter or behavior key', async () => {
    const root = path.join(pressureRoot, 'hover-name-normalization');
    const filePath = path.join(root, 'src/hover-name-normalization-app.html');
    const resources = await readFile(path.join(root, 'src/resources.ts'), 'utf8');
    const html = (await readFile(filePath, 'utf8')).replace('</template>',
      '<p>${title | formatName & trackEdit}</p></template>');
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
        readFile: file => path.resolve(file) === filePath ? html : undefined,
        fileExists: file => path.resolve(file) === filePath ? true : undefined,
      })),
    });
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    for (const selected of ['FormatName', 'formatName', 'TrackEdit', 'trackEdit']) {
      const result = app.ask({
        kind: SemanticAppQueryKind.TemplateRename,
        cursor: cursorInside(html, filePath, selected, selected),
        newName: 'renamed',
      });
      const plan = result.value as SemanticTemplateRenameResult;
      expect(plan.status).toBe('available');
      expect(plan.edits).toHaveLength(2);
      for (const [filename, source, original] of [
        [path.basename(filePath), html, selected],
        ['resources.ts', resources, "'" + selected + "'"],
      ] as const) {
        const edit = plan.edits.find(row => row.source?.path && path.basename(row.source.path) === filename);
        if (edit?.source?.start == null || edit.source.end == null) throw new Error('Missing edit span in ' + filename);
        expect(source.slice(edit.source.start, edit.source.end)).toBe(selected);
        const applied = source.slice(0, edit.source.start) + edit.newText + source.slice(edit.source.end);
        expect(applied).toBe(source.replace(original, original.replace(selected, 'renamed')));
      }
    }
  }, 60_000);
});

function cursorInside(
  text: string,
  filePath: string,
  marker: string,
  token: string,
) {
  const start = tokenStart(text, marker, token);
  const offset = start + 1;
  const before = text.slice(0, offset);
  const lines = before.split(/\r?\n/gu);
  return {
    filePath,
    offset,
    line: lines.length - 1,
    character: lines.at(-1)?.length ?? 0,
  };
}

function tokenStart(
  text: string,
  marker: string,
  token: string,
  markerOccurrence = 1,
): number {
  let markerStart = -1;
  for (let occurrence = 0; occurrence < markerOccurrence; occurrence += 1) {
    markerStart = text.indexOf(marker, markerStart + 1);
  }
  if (markerStart < 0) {
    throw new Error(`Missing marker '${marker}' occurrence ${markerOccurrence}.`);
  }
  const start = text.indexOf(token, markerStart);
  if (start < 0 || start >= markerStart + marker.length) {
    throw new Error(`Missing token '${token}' inside '${marker}'.`);
  }
  return start;
}
