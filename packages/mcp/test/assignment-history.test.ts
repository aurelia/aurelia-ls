import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import { assignmentHistory } from '../../../scripts/application-histories/assignments.mjs';
import { stageAssignments } from '../../../scripts/application-histories/stage-assignments.mjs';
import type { FindingChange } from '../src/tasks/finding-changes.js';
import { server } from './support/entries.js';

const form = 'src/routes/task-item-list-route.html';
const owner = 'src/routes/task-item-list-route.ts';
const peer = 'src/routes/review-item-list-route.html';
const detail = 'src/routes/task-item-detail-route.html';
const state = 'src/task-item-browse-state.ts';
const method = 'projectLabelForTaskItem';
const binding = 'value.bind="title"';

type Call = { name: string; arguments: Record<string, unknown> };

test('a saved check tracks both assignment consumers through separate repairs in one client', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'assignment-check-'));
  const client = new Client({ name: 'assignment-check', version: '1' });
  const read = (file: string) => readFileSync(path.join(workspaceRoot, file), 'utf8');
  const check = (args = {}) => ({ name: 'aurelia_check', arguments: { workspaceRoot, ...args } });
  async function ask(input: Call, expected = 'answered') {
    const reply = await client.callTool(input) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as { result: string; value: Record<string, unknown> };
    expect(answer.result, text).toBe(expected);
    expect(answer.value.projectKey).toBe('project-milestone-hub');
    return answer.value;
  }
  try {
    stageAssignments(workspaceRoot);
    const history = assignmentHistory(read);
    const review = read(peer);
    const start = read(form).indexOf(binding) + binding.indexOf('title');
    const title = { path: form, start, end: start + 'title'.length };
    const uses = [form, detail].map(file => {
      const index = read(file).indexOf(method);
      expect(index).toBeGreaterThan(0);
      return { path: file, start: index, end: index + method.length };
    });
    const plan = { name: 'aurelia_rename', arguments: {
      workspaceRoot, filePath: form, offset: start, expectedText: 'title', newName: 'topic',
    } };
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const baseline = await ask(check({ view: 'baseline' }));
    expect(baseline).toMatchObject({ count: 0, templateScope: { request: 'project', representation: 'represented' } });
    const compare = baseline.compareCall as Call;
    const held = await ask(plan);
    const edits = [
      { source: title, oldText: 'title', newText: 'topic' },
      ...['title: string', 'this.title,'].map(anchor => {
        const offset = read(owner).indexOf(anchor) + anchor.indexOf('title');
        return { source: { path: owner, start: offset, end: offset + 5 }, oldText: 'title', newText: 'topic' };
      }),
    ];
    expect(held).toMatchObject({ status: 'available', edits });
    let changesPage: Call;
    let broken: Call;
    for (const { id, saved } of history) {
      // Drafts are visible to the editor only. Keep the disk reader alive;
      // never present the same-width change as a fresh workspace.
      for (const [file, text] of Object.entries(saved)) {
        if (read(file) !== text) writeFileSync(path.join(workspaceRoot, file), text as string);
      }
      if (id === 'owner') {
        const stale = await ask(held.recheckCall as Call, 'invalid');
        expect(stale).not.toHaveProperty('edits');
        expect(stale).not.toHaveProperty('recheckCall');
      }
      const result = await ask(compare);
      const brokenTitle = id === 'owner' || id === 'repair';
      const brokenUses = id === 'dependency' ? uses : id === 'list' ? [uses[1]!] : [];
      const expected = brokenTitle
        ? ['binding-source-assignment-strictness', 'missing-expression-member'].map(diagnosticKind => ({ source: title, diagnosticKind }))
        : brokenUses.flatMap(source => ['missing-expression-member', 'template-expression-typescript-diagnostic']
          .map(diagnosticKind => ({ source, diagnosticKind })));
      expect(result, id).toMatchObject({
        comparison: 'reported', since: baseline.baselineId,
        totals: { added: expected.length, absent: 0, relocated: 0, unchanged: 0 },
      });
      const changes = result.rows as FindingChange[];
      expect(changes).toHaveLength(expected.length);
      for (const finding of expected) {
        expect(changes).toContainEqual(expect.objectContaining({
          kind: 'added', finding: expect.objectContaining({ ...finding, source: expect.objectContaining(finding.source) }),
        }));
      }
      if (id === 'dependency') {
        broken = (await ask(check({ view: 'baseline' }))).compareCall as Call;
        changesPage = (await ask(check({ ...compare.arguments, page: { size: 1 } }))).nextCall as Call;
      }
      if (id === 'list') {
        const stale = await ask(changesPage, 'invalid');
        expect(stale).toMatchObject({ nextCall: null, restartCall: { arguments: { since: baseline.baselineId } } });
        const repair = await ask(broken);
        expect(repair.totals).toEqual({ added: 0, absent: 2, relocated: 0, unchanged: 2 });
        for (const row of repair.rows as FindingChange[]) {
          expect(row).toMatchObject({ kind: 'absent', finding: { source: uses[0] } });
        }
      }
      if (id === 'list' || id === 'complete') {
        // Until detail is repaired, renaming back would silently capture
        // its old lookup without showing it as part of the edit plan.
        const selected = 'projectTitleForTaskItem';
        const offset = read(state).indexOf(selected + '(');
        const reverse = await ask({ name: 'aurelia_rename', arguments: {
          workspaceRoot, filePath: state, offset, expectedText: selected, newName: method,
        } });
        if (id === 'list') {
          expect(reverse).toMatchObject({
            status: 'not-available', reason: 'name-conflict', edits: [], recheckCall: null,
            displayText: expect.stringContaining(detail),
          });
        } else {
          const targets = [...uses, { path: state, start: offset, end: offset + selected.length }];
          expect(reverse).toMatchObject({ status: 'available', editCount: 3 });
          expect(reverse.edits).toHaveLength(3);
          for (const source of targets) {
            expect(read(source.path).slice(source.start, source.end)).toBe(selected);
            expect(reverse.edits).toContainEqual(expect.objectContaining({
              source: expect.objectContaining(source), oldText: selected, newText: method,
            }));
          }
        }
      }
      if (id === 'restore') expect((await ask(plan)).edits).toMatchObject(edits);
      expect(read(peer)).toBe(review);
      for (const [file, text] of Object.entries(saved)) expect(read(file)).toBe(text);
    }
  } finally {
    await client.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 180_000);
