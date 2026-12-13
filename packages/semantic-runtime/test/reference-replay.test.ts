import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const filePath = 'src/product-card.ts';
const script = path.resolve(workspaceRoot, filePath);
const original = readFileSync(script, 'utf8');
const cursor = { filePath, line: 9, character: 45 };
const request = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
const references = { kind: 'template-references', cursor, page: { size: 0 } } as const;

test('reference continuations follow the selected semantic locus, not the extension or first page row', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const inline = original.replace('  template,', "  template: '<p>${labelText}</p>',")
      .replace("  @bindable title", "  read() { return this.labelText; }\n  @bindable title");
    overlay.write(script, inline);
    for (const [needle, origin, rename] of [
      ['labelText =', 'typescript-member', 'template-rename-from-typescript'],
      ['labelText;', 'typescript-member', 'template-rename-from-typescript'],
      ['labelText}', 'template', 'template-rename'],
    ] as const) {
      const source = { ...cursor, offset: inline.indexOf(needle) + 1 };
      const reply = await runtime.answerAppQuery({ ...request, ...references, cursor: source });
      expect(reply.value).toMatchObject({ origin, rows: [], selectedMemberName: 'labelText' });
      const targets = reply.continuations!.filter(c => c.kind !== 'next-page').map(c => c.targetQuery!);
      if (origin === 'typescript-member') expect(targets.map(t => t.kind)).toEqual([rename]);
      const prepare = targets.find(t => t.kind === rename)!;
      expect(prepare.cursor?.offset).toBe(source.offset);
      expect(prepare.newName).toBeUndefined();
      const prepared = await runtime.answerAppQuery({ ...request, ...prepare });
      expect(prepared.value).toMatchObject({ status: 'available', edits: [], selectedMemberName: 'labelText' });
    }
    const resource = await runtime.answerAppQuery({
      ...request, ...references, cursor: { ...cursor, offset: inline.indexOf("'product-card'") + 2 },
    });
    expect(resource.value).toMatchObject({ origin: 'typescript-resource' });
    expect(resource.continuations?.some(c => c.targetQueryKind === 'template-rename-from-typescript')).not.toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a stale reference cannot become a successful empty read when its declaration disappears', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const first = await runtime.answerAppQuery({ ...request, ...references });
    const next = first.continuations!.find(c => c.kind === 'next-page')!.targetQuery!;
    expect((await runtime.answerAppQuery({ ...request, ...next })).page!.returnedRows).toBeGreaterThan(0);
    overlay.write(script, original.replace(/.*labelText.*/, ' '.repeat(60)));
    const stale = await runtime.answerAppQuery({ ...request, ...next });
    expect(stale).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } }, value: { rows: [] } });
    expect(stale.continuations ?? []).toEqual([]);
    const fresh = await runtime.answerAppQuery({ ...request, ...references });
    expect(fresh).toMatchObject({ result: 'answered', selection: 'absent' });
    expect(fresh.continuations ?? []).toEqual([]);
    overlay.write(script, original);
    expect(await runtime.answerAppQuery({ ...request, ...references })).toMatchObject({ result: 'answered', selection: 'exact' });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('missing or out-of-file reference and edit cursors do not trigger checker failures or hint at edits', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot });
  try {
    const queries = (['template-references', 'template-rename-from-typescript', 'template-rename'] as const).map(kind => ({ kind }));
    for (const query of queries) {
      const missing = await runtime.answerAppQuery({ ...request, ...query });
      expect(missing).toMatchObject({ result: 'invalid', summary: expect.stringMatching(/cursor/) });
    }
    const batch = await runtime.answerAppQueries({ ...request, queries });
    expect(batch.value.appWorldOpened).toBe(false);
    expect(batch.value.rows.every(row => row.answer.result === 'invalid')).toBe(true);
    for (const bad of [{ line: 10_000 }, { character: 10_000 }, { offset: original.length + 1 }]) {
      const results = await runtime.answerAppQueries({ ...request, queries: queries.map(q => ({ ...q, cursor: { ...cursor, ...bad } })) });
      for (const { answer } of results.value.rows) {
        expect(answer.result).toBe('invalid');
        expect(answer.continuations ?? []).toEqual([]);
      }
    }
    expect((await runtime.answerAppQuery({ ...request, ...references })).selection).toBe('exact');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
