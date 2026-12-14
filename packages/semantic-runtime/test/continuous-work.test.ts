import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import * as cursors from '../src/api/template-completion.js';
import { semanticRuntimeAnalysisReceiptFor as receipt, SemanticRuntimeAnalysisReceipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const file = (name: string) => path.join(root, 'src', name);
const original = readFileSync(file('product-card.html'), 'utf8');
const cursor = (filePath: string, text: string, token: string) => {
  const at = text.indexOf(token);
  expect(at).toBeGreaterThanOrEqual(0);
  const lines = text.slice(0, at + 1).split('\n');
  return { filePath, line: lines.length - 1, character: lines.at(-1)!.length };
};
const request = { inquiryProfile: 'lsp-cursor', appRetention: 'retain-app', includeAuthoringTemplates: true } as const;

afterEach(() => { vi.restoreAllMocks(); });

test('references and template rename resolve one selection per materialization without reusing it across changes', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const read = vi.spyOn(cursors, 'readSemanticTemplateCursorInfo');
  try {
    const script = file('product-card.ts');
    const view = file('product-card.html');
    const usages = file('app.html');
    for (const [filePath, token, member] of [
      [view, 'labelText', 'labelText'],
      [usages, 'display-label.bind', 'display-label'],
      [script, 'labelText', 'labelText'],
    ] as const) {
      const location = cursor(filePath, readFileSync(filePath, 'utf8'), token);
      read.mockClear();
      const references = await runtime.answerAppQuery({ ...request, kind: 'template-references', cursor: location });
      expect(references.value).toMatchObject({ selectedMemberName: member });
      expect(read).toHaveBeenCalledTimes(1);
      const plan = await runtime.answerAppQuery({
        ...request, cursor: location, kind: filePath === script ? 'template-rename-from-typescript' : 'template-rename',
        newName: 'headline',
      });
      expect(plan.value).toMatchObject({ status: 'available', selectedMemberName: member });
      expect(read).toHaveBeenCalledTimes(filePath === script ? 1 : 2);
    }

    read.mockClear();
    const at = cursor(view, original, 'labelText');
    const ask = () => runtime.answerAppQuery({ ...request, kind: 'template-references', cursor: at, detail: 'handles' });
    const before = await ask();
    expect(read).toHaveBeenCalledTimes(1);
    overlay.write(view, original.replace('labelText', '         '));
    expect(receipt(before)!.isCurrent()).toBe(false);
    expect((await ask()).selection).toBe('absent');
    expect(read).toHaveBeenCalledTimes(2);
    overlay.write(view, original);
    expect((await ask()).value).toMatchObject({ selectedMemberName: 'labelText' });
    expect(read).toHaveBeenCalledTimes(3);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('an edit inquiry shares sealed evidence across forks but never shares disposal or a validation result', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const forks = vi.spyOn(SemanticRuntimeAnalysisReceipt.prototype, 'fork');
  try {
    const view = file('product-card.html');
    const answer = await runtime.answerAppQuery({
      ...request, kind: 'template-rename', cursor: cursor(view, original, 'labelText'), newName: 'headline',
    });
    const held = receipt(answer)!;
    const first = held.fork(), second = held.fork();
    expect(forks.mock.calls.length).toBeGreaterThan(2);
    for (const [i, owner] of forks.mock.contexts.entries()) {
      if (!(owner instanceof SemanticRuntimeAnalysisReceipt)) throw new Error('Unbound proof fork');
      const child: SemanticRuntimeAnalysisReceipt = forks.mock.results[i]!.value;
      expect(child).not.toBe(owner);
      expect(child.basis).toBe(owner.basis);
      expect(child.projectInputReads).toBe(owner.projectInputReads);
      expect(child.semanticFactReads).toBe(owner.semanticFactReads);
      expect(Object.isFrozen(child.basis) && Object.isFrozen(child.projectInputReads) && Object.isFrozen(child.semanticFactReads)).toBe(true);
    }
    first.dispose();
    expect(first.isCurrent()).toBe(false);
    expect(() => first.fork()).toThrow(/disposed/);
    expect(second.isCurrent()).toBe(true);
    held.dispose();
    expect(second.isCurrent()).toBe(true);
    overlay.write(view, original + ' ');
    expect(second.validate().changedReadKeys).toContain(runtime.workspace.sourceWorld.projectInputAuthority.fileContentReadKey(view));
    overlay.write(view, original);
    expect(second.isCurrent()).toBe(true);
    runtime.sessionAnalysisCacheClear();
    expect(second.isCurrent()).toBe(false);
    second.dispose();
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
