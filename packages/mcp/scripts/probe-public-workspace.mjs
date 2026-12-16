import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { cliCheck, invoke, task, withServer } from './probe-public.mjs';
import { templateFile, withSavedText } from './probe-saved-template-diagnostics.mjs';

function span(source) {
  return [source.path, source.start, source.end];
}

function assertFileCheck(answer, file, projectKey, expected) {
  assert.equal(answer.coverage, 'complete');
  assert.equal(answer.value.projectKey, projectKey);
  assert.equal(answer.value.filePath, file.hostPath);
  assert.equal(answer.page.exhausted, true);
  assert.equal(answer.page.totalRows, expected.length);
  const scope = answer.value.templateScope;
  assert.equal(scope.representation, 'represented', 'An empty result does not prove a template was checked');
  assert.equal(scope.representedFiles, 1);
  assert.deepEqual(answer.value.rows.map(row => [row.diagnosticKind, ...span(row.source)]), expected);
}

async function followCheck(client, call) {
  assert.equal(call.name, 'aurelia_check');
  return task(client, call.name, call.arguments);
}

/** Follow a public handoff to the check. Prove what both ends of a proposed edit actually name. */
export async function probeMember(client, file, declaration) {
  const { root: workspaceRoot, filePath, start } = file;
  const args = { workspaceRoot, filePath };
  const { projectKey, checkCall } = (await task(client, 'aurelia_map', args)).value;
  assert(projectKey);
  const clean = await followCheck(client, checkCall);
  assertFileCheck(clean, file, projectKey, []);
  const location = { ...args, offset: start + 1 };
  const answer = await task(client, 'aurelia_explain', location);
  const member = answer.value.selectedMember;
  assert.equal(answer.selection, 'exact');
  assert.equal(member.name, 'message');
  const source = path.join(workspaceRoot, declaration);
  const model = await readFile(source, 'utf8');
  const token = model.indexOf('message =');
  assert(token >= 0);
  const usage = [filePath, start, start + 'message'.length];
  const target = [declaration, token, token + 'message'.length];
  assert.deepEqual(span(answer.value.activeSource), usage);
  assert.deepEqual(span(member.source), target);

  const plan = await task(client, 'aurelia_rename', { ...location, newName: 'headline', expectedText: 'message' });
  assert.equal(plan.value.status, 'available');
  assert.equal(plan.value.selectedText, 'message');
  assert.equal(plan.value.editCount, 2);
  assert.deepEqual(plan.value.edits.map(e => [...span(e.source), e.oldText, e.newText]).sort(),
    [usage, target].map(s => [...s, 'message', 'headline']).sort());
  assert.equal(await readFile(source, 'utf8'), model);
  assert.equal(await readFile(file.hostPath, 'utf8'), file.original);
  return { projectKey, usage, target, typeScript: clean.value.typeScript, recheckCall: plan.value.recheckCall };
}

// Neither the selected text nor its location moved. Only the set of consumers changed.
async function recheckRename(client, file, call) {
  assert.equal(call.name, 'aurelia_rename');
  assert.equal((await task(client, call.name, call.arguments)).value.editCount, 2);
  const extra = file.original + '<p>${message}</p>\n';
  return withSavedText(file, extra, async () => {
    const { answer } = await invoke(client, call.name, call.arguments);
    assert.equal(answer.result, 'invalid');
    assert(!answer.value.edits?.length, 'Never offer a partial stale edit');
    const { page, ...again } = call.arguments;
    assert(page.cursor);
    const { edits } = (await task(client, call.name, again)).value;
    assert.equal(edits.length, 3);
    assert(edits.some(edit => edit.source.path === file.filePath && edit.source.start === extra.lastIndexOf('message')));
  });
}

// Hold the workspace unchanged across processes. Application generations
// are local to the issuer; a continuation over the fixed catalog is portable.
async function checkContinuations(client, fresh, workspaceRoot) {
  const start = { workspaceRoot, view: 'projects', page: { size: 1 } };
  const next = async server => (await task(server, 'aurelia_map', start)).value.nextCall;
  const choice = async (server, call) => (await task(server, call.name, call.arguments)).value.choices[0];
  const call = await next(client);
  const expected = await choice(client, call);
  const { answer } = await invoke(fresh, call.name, call.arguments);
  assert.equal(answer.result, 'invalid');
  assert.equal(answer.page.cursorProblem.kind, 'stale');
  const recovered = await choice(fresh, await next(fresh));
  assert.equal(recovered.projectKey, expected.projectKey);
  assert.equal(recovered.rootDir, expected.rootDir);

  const { nextCall } = (await invoke(client, 'aurelia_find_guidance', { view: 'patterns', page: { size: 1 } })).answer;
  const patterns = async server => (await invoke(server, nextCall.name, nextCall.arguments)).answer.patterns;
  const portable = await patterns(client);
  assert.equal(portable.length, 1);
  assert.deepEqual(await patterns(fresh), portable);
  return { workspace: answer.page.cursorProblem.kind, recovered: recovered.projectKey, pattern: portable[0].patternId };
}

async function projects(client, workspaceRoot, roots) {
  const ambiguous = await task(client, 'aurelia_check', { workspaceRoot });
  assert.equal(ambiguous.selection, 'ambiguous', 'Do not choose a sibling by default');
  const found = new Map();
  let call = { name: 'aurelia_map', arguments: { workspaceRoot, view: 'projects', page: { size: 1 } } };
  do {
    assert.equal(call.name, 'aurelia_map');
    const { choices, nextCall, more } = (await task(client, call.name, call.arguments)).value;
    assert.equal(choices.length, 1);
    const [row] = choices;
    assert(!found.has(row.rootDir), 'Repeated project page');
    found.set(row.rootDir, row.projectKey);
    assert.equal(Boolean(nextCall), more);
    call = nextCall;
  } while (call);
  assert.deepEqual([...found.keys()].sort(), [workspaceRoot, roots.conventionRoot, roots.inlineRoot, roots.libraryRoot].sort());
  return found;
}

async function probeComparison(client, file) {
  const args = { workspaceRoot: file.root, filePath: file.filePath };
  const markup = file.original + '<let ticket_name.bind="message"></let>\n';
  return withSavedText(file, markup, async () => {
    const current = async () => (await task(client, 'aurelia_framework', args)).value;
    const before = await current();
    assert.equal(before.active.profile, 'installed');
    const target = before.targets.find(t => t.profile === '2.0.0-rc.1');
    assert(target);
    const { value } = await task(client, 'aurelia_migration', { ...args, compareTo: target.profile });
    assert.equal(value.active.profile, 'installed');
    assert.equal(value.target.profile, target.profile);
    assert.deepEqual(value.installed.versions, ['2.0.0-rc.2']);
    const row = value.rows.find(r => r.rule === 'let-underscores');
    assert.equal(row?.status, 'changed');
    assert.equal(row.source.filePath, file.hostPath);
    assert.equal(markup.slice(row.source.start, row.source.end), 'ticket_name');
    assert(row.before.includes('ticket_name') && row.after.includes('ticketName'));
    assert.equal((await current()).active.profile, 'installed', 'A comparison must not change the active build');
    return { compareTo: target.profile, rule: row.rule, before: row.before, after: row.after };
  });
}

export async function probePublicWorkspace(client, launch, roots, checker) {
  const workspaceRoot = launch.cwd;
  const discovered = await projects(client, workspaceRoot, roots);
  const relative = (root, file) => path.relative(workspaceRoot, path.join(root, file)).split(path.sep).join('/');
  const html = await templateFile(workspaceRoot, relative(roots.conventionRoot, 'src/my-app.html'));
  const inline = await templateFile(workspaceRoot, relative(roots.inlineRoot, 'src/app.ts'));
  const comparison = await probeComparison(client, html);
  const saved = [];
  let continuations;
  for (const [file, other, app] of [[html, inline, roots.conventionRoot], [inline, html, roots.inlineRoot]]) {
    const { recheckCall, ...member } = await probeMember(client, file, file.filePath.replace(/\.html$/, '.ts'));
    if (file === html) await recheckRename(client, file, recheckCall);
    assert.equal(member.projectKey, discovered.get(app));
    assert.equal(member.typeScript.versionRelation, 'same-package');
    assert.equal(await realpath(member.typeScript.workspace.packageJsonPath), checker);
    assert.equal(await realpath(member.typeScript.analyzer.packageJsonPath), checker);
    const scope = { workspaceRoot, filePath: file.filePath };
    const { baselineId, compareCall, count } = (await task(client, 'aurelia_check', { ...scope, view: 'baseline' })).value;
    assert.equal(count, 0);
    assert(baselineId && compareCall.arguments.since === baselineId);
    const expected = ['missing-expression-member', file.filePath, file.start, file.start + file.wrong.length];
    await withSavedText(file, file.changed, async () => {
      const delta = await followCheck(client, compareCall);
      assert.equal(delta.value.comparison, 'reported');
      assert.deepEqual(delta.value.rows.map(({ kind, finding }) => [kind, finding.diagnosticKind, ...span(finding.source)]),
        [['added', ...expected]]);
      const { text, answer } = await invoke(client, 'aurelia_check', scope);
      assert.equal(answer.result, 'answered');
      assertFileCheck(answer, file, member.projectKey, [expected]);
      assert(text.includes(file.wrong) && text.includes(file.filePath), 'Text-only client missed the saved defect');
      const peer = await task(client, 'aurelia_check', { workspaceRoot, filePath: other.filePath });
      assertFileCheck(peer, other, discovered.get(file === html ? roots.inlineRoot : roots.conventionRoot), []);
      assertFileCheck(cliCheck(launch, workspaceRoot, file.filePath), file, member.projectKey, [expected]);
      await withServer(launch, 'default', async fresh => {
        if (file === html) continuations = await checkContinuations(client, fresh, workspaceRoot);
        const lost = await followCheck(fresh, compareCall);
        assert.equal(lost.value.comparison, 'unavailable', 'Baselines must not cross process boundaries');
        assertFileCheck(await followCheck(fresh, lost.value.checkCall), file, member.projectKey, [expected]);
      });
    });
    const restored = await followCheck(client, compareCall);
    assert.equal(restored.value.comparison, 'reported');
    assert.deepEqual(restored.value.rows, []);
    assertFileCheck(await task(client, 'aurelia_check', scope), file, member.projectKey, []);
    saved.push({ ...member, added: expected });
  }
  return { comparison, continuations, saved };
}
