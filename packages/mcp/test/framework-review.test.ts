import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import {
  SEMANTIC_FRAMEWORK_TARGETS,
  SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
  SEMANTIC_RUNTIME_API_VERSION,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  type SemanticAppDiagnosticsResult,
  type SemanticFrameworkReport,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeSummary,
} from '@aurelia-ls/semantic-runtime';
import { pageFrameworkReport, type AureliaMcpFrameworkReview } from '../src/framework-review.js';
import { aureliaMcpResultText } from '../src/result-text.js';
import { AureliaMcpSemanticRuntimeAdapter, projectDetachedAureliaMcpResponse } from '../src/runtime-adapter.js';

type Review = Extract<AureliaMcpFrameworkReview, { active: unknown }>;
import { server } from './support/entries.js';
const projectTool = 'aurelia_project_configurations';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';
const master = 'master-af62886741';
const html = [
  '<p>📝</p>',
  '<let review_name.bind="message" review-title.bind="message"></let>',
  '<p>${review_name} ${reviewName} ${reviewTitle}</p>',
  '<textarea>Hello ${message}</textarea>',
].join('\n');

function nextCursor({ text, answer }: { text: string; answer: SemanticRuntimeAnswer<unknown> }): string {
  const token = text.match(/; nextCursor=(\S+)\./u)?.[1];
  expect(token).toBeTruthy();
  expect(token).toBe(answer.page?.nextCursor);
  return token!;
}

test('one byte budget covers both sides and cursors also bind identical findings to their exact input', () => {
  const observation = {
    rule: 'native-text', filePath: 'view.html', start: 5, end: 14, state: 'unknown', value: 'unknown', message: '📝'.repeat(30),
  } as const;
  const active = {
    profile: 'installed', revision: null, label: 'Installed', packages: [], rules: [], observations: [observation], summary: '',
  } as const;
  const basis = {
    schemaVersion: SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
    runtimeApiVersion: SEMANTIC_RUNTIME_API_VERSION,
    semanticWorkspaceKey: 'workspace', sourceWorldRevision: 'world', semanticModelRevision: 'model', revision: 'one',
  };
  const input: SemanticRuntimeAnswer<SemanticFrameworkReport> = {
    schemaVersion: SEMANTIC_RUNTIME_API_VERSION, summary: '', analysisBasis: basis,
    result: SemanticRuntimeAnswerResult.Answered, selection: SemanticRuntimeAnswerSelection.NotApplicable,
    coverage: SemanticRuntimeAnswerCoverage.Open, value: {
      projectKey: 'app', projectRoot: '/app', summary: '', active, proposed: active, changes: [], unchanged: [],
    },
  };
  const policy = { maxRowsJsonBytes: 64 };
  const first = pageFrameworkReport(input, undefined, policy);
  expect(first.page).toMatchObject({ totalRows: 2, size: 10, byteClamped: true, returnedRows: 1 });
  expect(first.value).toMatchObject({ active: { observations: [observation] }, proposed: { observations: [] } });
  const cursor = first.page!.nextCursor!;
  const last = pageFrameworkReport(input, { cursor }, policy);
  expect(last.page).toMatchObject({ exhausted: true, nextCursor: null });
  expect(last.value).toMatchObject({ active: { observations: [] }, proposed: { observations: [observation] } });
  for (const [change, problem] of [
    [{ revision: 'two' }, 'stale'], [{ semanticWorkspaceKey: 'other' }, 'query-mismatch'],
  ] as const) {
    const different = pageFrameworkReport({ ...input, analysisBasis: { ...basis, ...change } }, { cursor }, policy);
    expect(different).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: problem } } });
  }

  const missing = pageFrameworkReport({
    ...input, value: {
      ...input.value,
      active: {
        ...active, observations: [],
        rules: [{ id: 'conventions-export', state: 'unknown', explanation: 'Missing plugin.' }],
      },
      proposed: null,
    },
  }, { size: 0 }, policy);
  expect(missing.value).toMatchObject({ totals: { unknownObservations: 0, activeUnknownRules: 1 } });
  const text = aureliaMcpResultText({ tool: projectTool, value: missing });
  expect(text).toContain('Unknown rules can leave sites unobserved');
  expect(text).toContain('conventions-export [unknown]: Missing plugin.');
});

// Simulated release metadata may supply declarations, never a fake JS
// implementation that pretends to be a published build.
function writeProject(root: string, version: string) {
  const write = (name: string, value: string) => writeFileSync(path.join(root, name), value);
  mkdirSync(root);
  write('package.json', JSON.stringify({ type: 'module', dependencies: { '@aurelia/runtime-html': version } }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
  } }));
  write('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'review-app', template }) export class App { message = 'hello' }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  write('typings.d.ts', "declare module '*.html' { const value:string; export default value; }");
  write('app.html', html);
  for (const name of ['runtime-html', 'runtime', 'expression-parser', 'template-compiler', 'kernel', 'metadata', 'platform', 'platform-browser']) {
    const source = fileURLToPath(new URL('../../../aurelia/packages/' + name + '/', import.meta.url));
    const directory = path.join(root, 'node_modules/@aurelia', name);
    cpSync(path.join(source, 'dist/types'), path.join(directory, 'types'), { recursive: true });
    const dependencies = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8')).dependencies ?? {};
    writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      name: '@aurelia/' + name, version, types: 'types/index.d.ts',
      dependencies: Object.fromEntries(Object.keys(dependencies).map(key => [key, version])),
    }));
  }
  return {
    write,
    manifest: path.join(root, 'node_modules/@aurelia/template-compiler/package.json'),
    config: path.join(root, 'aurelia.project.json'),
    file: path.join(root, 'app.html'),
  };
}

test('stdio: discover versions, compare the selected root, reject stale evidence and recheck saved inputs', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-mcp-reviews-'));
  const client = new Client({ name: 'framework-review', version: '1' });
  async function invoke(name: string, args: Record<string, unknown>) {
    return await client.callTool({ name, arguments: { workspaceRoot, ...args } }) as CallToolResult;
  }
  async function read<T>(name: string, args: Record<string, unknown>, expected = 'answered') {
    const result = await invoke(name, args);
    const text = result.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(result.isError, text).not.toBe(true);
    const answer = result.structuredContent!.value as SemanticRuntimeAnswer<T>;
    expect(answer.result, text).toBe(expected);
    return { answer, text, value: answer.value };
  }
  const review = (projectKey: string, compareTo?: string, size = 200, cursor?: string | null) =>
    read<Review>(projectTool, { projectKey, view: 'framework', compareTo, page: { size, cursor } });
  async function rejectCursor(projectKey: string, compareTo: string, cursor: string, kind: string) {
    const { answer, text } = await read(projectTool, {
      projectKey, view: 'framework', compareTo, page: { size: 1, cursor },
    }, 'invalid');
    expect(answer.page).toMatchObject({ returnedRows: 0, nextCursor: null, cursorProblem: { kind } });
    expect(answer.value).not.toHaveProperty('active');
    expect(answer.value).not.toHaveProperty('changes');
    expect(text).toContain('restart paging');
    expect(text).not.toContain('review_name');
  }
  try {
    const first = writeProject(path.join(workspaceRoot, 'first'), rc1);
    const second = writeProject(path.join(workspaceRoot, 'second'), rc2);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, '--expert'], cwd: workspaceRoot }));
    const listed = await client.listTools();
    const tool = listed.tools.find(tool => tool.name === projectTool)!;
    expect(tool.description).toContain('view=framework');
    expect(tool.description).toContain('view=packages');
    expect(client.getInstructions()).toContain('including for routing');
    expect(client.getInstructions()).toContain('pre-merge #2595');
    expect(client.getInstructions()).toContain('compareTo');
    const keyByRoot = new Map<string, string>();
    let cursor: string | null | undefined;
    do {
      const map = await read<SemanticRuntimeSummary>('aurelia_workspace_overview', { projectPage: { size: 1, cursor } });
      // Follow exactly what a text-only client can see, not the default app.
      const project = JSON.parse(map.text.match(/^Project: (.+)$/m)![1]!);
      expect(map.value.projects[0]).toMatchObject(project);
      keyByRoot.set(path.basename(project.rootDir), project.projectKey);
      cursor = map.answer.page?.nextCursor;
      if (cursor != null) expect(map.text).toContain(cursor);
    } while (cursor != null);
    const alpha = keyByRoot.get('first')!;
    const beta = keyByRoot.get('second')!;
    expect(alpha).not.toBe(beta);
    const active = await review(alpha);
    expect(active.value.proposed).toBeNull();
    expect(active.value.active.profile).toBe('installed');
    expect(active.value.active.packages).toContainEqual(expect.objectContaining({
      name: '@aurelia/template-compiler', version: rc1, status: 'resolved', manifest: first.manifest,
    }));
    expect(active.text).toContain(first.manifest);
    expect(active.text).not.toContain(second.manifest);
    const targets = [...active.text.matchAll(/^compareTo=(\S+) — (.+)$/gmu)].map(([, profile, label]) => ({ profile, label }));
    expect(targets).toEqual(active.value.targets);
    expect(targets.map(target => target.profile)).toEqual(['installed', ...SEMANTIC_FRAMEWORK_TARGETS]);
    for (const { profile, label } of targets) {
      expect(active.text).toContain(profile);
      expect(active.text).toContain(label);
      expect(JSON.stringify(tool.inputSchema.properties?.compareTo)).toContain(profile);
    }
    const diagnosticSites = async () => (await read<SemanticAppDiagnosticsResult>('aurelia_app_diagnostics', {
      projectKey: alpha, sourceFile: { filePath: first.file }, page: { size: 100 }, appRetention: 'retain-app',
    })).value.rows.map(row => html.slice(row.source?.start, row.source?.end));
    const before = await diagnosticSites();
    expect(before).toContain('review_name');
    expect(before).not.toContain('reviewName');

    const upgrade = targets.find(target => target.profile === rc2)!.profile!;
    const packages = { view: 'packages', projectKey: alpha, packageName: '@aurelia/template-compiler',
      excludedWorkspaceRoots: ['old-app'] };
    const zero = await read<Review>(projectTool, { ...packages, page: { size: 0 } });
    expect(zero.value).toMatchObject({ installed: { versions: [rc1] }, active: { observations: [], packages: [] } });
    const next = JSON.parse(zero.text.match(/^Next call: (.+)$/m)![1]!);
    expect(next).toEqual(zero.value.nextCall);
    expect(next).toMatchObject({ name: projectTool, arguments: { ...packages, workspaceRoot } });
    const selected = await read<Review>(next.name, next.arguments);
    expect(selected.text).toContain(first.manifest);
    expect(selected.text).toContain('JS candidate: unavailable');
    expect(selected.value.active.packages).toContainEqual(expect.objectContaining({
      manifest: first.manifest, runtimeFile: null, build: expect.objectContaining({ state: 'unavailable' }),
    }));
    expect(selected.value.active.packages.every(edge => edge.name === packages.packageName)).toBe(true);
    expect(selected.text).not.toContain(second.manifest);
    await read(projectTool, { ...next.arguments, packageName: 'aurelia' }, 'invalid');
    await read(projectTool, { ...next.arguments, projectKey: beta }, 'invalid');
    const summary = await review(alpha, upgrade, 0);
    expect(summary.text).toContain('not a comparison with an earlier install or edit');
    expect(summary.value.guidance).toContain('Unchanged means the observation agrees');
    expect(summary.value.nextCall?.arguments).toMatchObject({ workspaceRoot, view: 'framework', projectKey: alpha, compareTo: upgrade });
    expect(summary.answer.page).toMatchObject({ size: 0, returnedRows: 0, exhausted: false });
    expect(summary.value.totals.changes).toBeGreaterThan(0);
    expect(summary.value.changes).toEqual([]);
    expect(summary.value.active.packages).toEqual([]);
    const head = await review(alpha, upgrade, 1, nextCursor(summary));
    const change = head.value.changes[0]!;
    expect(change).toMatchObject({ rule: 'let-underscores', filePath: first.file, kind: 'changed' });
    expect(html.slice(change.start, change.end)).toBe('review_name');
    expect(change.before).toContain('reviewName');
    expect(change.after).toContain('review_name');
    expect(head.text).toContain(change.message);
    expect(change.unverifiedTarget).toBe(true);
    expect(head.text).toContain('Changed [not verified for rename]');
    expect(head.text).toContain(first.file + '@' + change.start + '..' + change.end);
    const continuation = nextCursor(head);
    const tail = await review(alpha, upgrade, 999, continuation);
    expect(tail.answer.page).toMatchObject({ exhausted: true, clamped: true, size: 200 });
    expect(tail.value.changes).not.toContainEqual(change);
    expect(tail.value.unchanged.some(row => html.slice(row.start, row.end) === 'review-title')).toBe(true);
    expect(tail.text).toContain('Unchanged');
    expect(head.answer.analysisBasis?.revision).toBe(tail.answer.analysisBasis?.revision);
    await rejectCursor(alpha, master, continuation, 'query-mismatch');
    await rejectCursor(beta, rc2, continuation, 'query-mismatch');
    await rejectCursor(alpha, rc2, 'not-a-cursor', 'malformed');
    expect(await diagnosticSites()).toEqual(before);
    expect((await review(alpha)).value).toEqual(active.value);

    const preview = targets.find(target => target.label!.includes('af62886741'))!.profile!;
    expect(preview).toBe(master);
    const proposed = await review(beta, preview);
    expect(proposed.value.proposed?.revision).toMatch(/^af62886741/);
    expect(proposed.value.active.packages.some(edge => edge.version === rc2)).toBe(true);
    expect(proposed.value.changes.some(row => row.rule === 'native-text' && row.filePath === second.file)).toBe(true);
    expect(proposed.text).toContain(proposed.value.proposed!.revision!);
    const betaPage = await review(beta, preview, 0);
    second.write('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: master }));
    await rejectCursor(beta, preview, nextCursor(betaPage), 'stale');
    const config = await read(projectTool, { projectKey: beta });
    expect(config.value).toMatchObject({ rows: [{ acceptedVersion: 2, frameworkProfile: master }] });
    expect(config.text).toContain('frameworkProfile=' + master);
    const reverse = await review(beta, 'installed');
    expect(reverse.value.active.profile).toBe(master);
    expect(reverse.value.active.packages).toEqual(proposed.value.active.packages);
    expect(reverse.value.proposed!.profile).toBe('installed');
    const forward = proposed.value.changes.find(row => row.rule === 'native-text')!;
    expect(reverse.value.changes).toContainEqual(expect.objectContaining({
      rule: forward.rule, start: forward.start, end: forward.end, before: forward.after, after: forward.before,
    }));
    unlinkSync(second.config);
    expect((await review(beta, master)).value).toEqual(proposed.value);

    first.write('app.html', html.replace('review_name.bind', 'review-name.bind'));
    await rejectCursor(alpha, rc2, continuation, 'stale');
    const repaired = await review(alpha, rc2);
    expect(repaired.value.changes.some(row => row.rule === 'let-underscores')).toBe(false);
    expect(repaired.answer.analysisBasis?.revision).not.toBe(head.answer.analysisBasis?.revision);
    first.write('app.html', html);
    const restored = await review(alpha, rc2, 1);
    expect(restored.value.changes).toEqual(head.value.changes);
    const manifest = readFileSync(first.manifest, 'utf8');
    writeFileSync(first.manifest, JSON.stringify({ ...JSON.parse(manifest), version: '1.0.0' }));
    await rejectCursor(alpha, rc2, nextCursor(restored), 'stale');
    const unknown = await review(alpha, rc2);
    expect(unknown.answer.coverage).toBe('open');
    expect(unknown.value.totals.activeUnknownRules).toBeGreaterThan(0);
    expect(unknown.value.active.observations).toContainEqual(expect.objectContaining({ rule: 'let-underscores', state: 'unknown' }));
    expect(unknown.value.changes.some(row => row.rule === 'let-underscores')).toBe(false);
    expect(unknown.value.unchanged.some(row => row.rule === 'let-underscores')).toBe(false);
    const unresolved = unknown.value.active.observations.find(row => row.rule === 'let-underscores')!;
    expect(unknown.text).toContain('Active unknown ' + first.file + '@' + unresolved.start + '..' + unresolved.end);
    expect(unknown.text).toContain(unresolved.message);
    expect(unknown.text).toContain('1.0.0 [unsupported]');
    writeFileSync(first.manifest, manifest);
    expect((await review(alpha)).value).toEqual(active.value);

    // The fallback is for missing JS only. A patched implementation with
    // the same advertised version is a discrepancy, not an installed RC.
    const entry = path.join(path.dirname(first.manifest), 'dist/esm/index.mjs');
    mkdirSync(path.dirname(entry), { recursive: true });
    writeFileSync(entry, 'throw Error("unexpected execution")');
    writeFileSync(first.manifest, JSON.stringify({ ...JSON.parse(manifest), main: 'dist/esm/index.mjs' }));
    const patched = await review(alpha, rc2);
    expect(patched.value.installed.conflicts).toBeGreaterThan(0);
    expect(patched.value.active.packages).toContainEqual(expect.objectContaining({
      version: rc1, runtimeFile: entry, build: expect.objectContaining({ state: 'unrecognized', matches: [] }),
    }));
    expect(patched.text).toContain('Build: unrecognized');
    expect(patched.text).toContain(entry);
    expect(patched.value.active.observations).toContainEqual(expect.objectContaining({ rule: 'let-underscores', state: 'unknown' }));
    expect(patched.value.changes.some(row => row.rule === 'let-underscores')).toBe(false);
    expect(patched.value.unchanged.some(row => row.rule === 'let-underscores')).toBe(false);
    await rejectCursor(alpha, rc2, nextCursor(restored), 'stale');
    writeFileSync(first.manifest, manifest);
    unlinkSync(entry);
    expect((await review(alpha)).value).toEqual(active.value);
    expect(readFileSync(first.file, 'utf8')).toBe(html);
    expect(readFileSync(second.file, 'utf8')).toBe(html);

    for (const args of [
      { ...packages, compareTo: rc2 }, { ...packages, view: 'framework' }, { ...packages, view: 'configurations' },
      { view: 'framework' }, { view: 'framework', projectKey: 'not-real' },
      { view: 'framework', projectKey: alpha, sourceFilePaths: [] },
      { view: 'framework', projectKey: alpha, compareTo: 'master' },
      { view: 'framework', projectKey: beta, compareTo: 'ga' },
      { view: 'framework', projectKey: beta, frameworkProfile: master },
      { projectKey: beta, compareTo: rc2 }, { projectKey: beta, view: 'serve', compareTo: rc2 },
    ]) expect((await invoke(projectTool, args)).isError).toBe(true);
  } finally {
    await client.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 180_000);

test('a guarded rename preserves open ownership and leads back to the compiler evidence', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-compiler-guard-'));
  const client = new Client({ name: 'rename-review', version: '1' });
  const scope = { workspaceRoot, excludedWorkspaceRoots: ['private'] };
  type Call = { name: string; arguments: Record<string, unknown> };
  async function ask(input: Call) {
    const reply = await client.callTool(input) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as SemanticRuntimeAnswer<{
      explainCall: Call; packagesCall: Call; referencesCall: Call; nextCall: Call; rows: unknown[];
    }>;
    return { ...answer, text };
  }
  try {
    const root = path.join(workspaceRoot, 'first');
    const app = writeProject(root, rc2);
    const script = readFileSync(path.join(root, 'app.ts'), 'utf8').replace('message =', 'reviewName = "fallback"; message =');
    app.write('app.ts', script);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    // Model the documented client filter, not an unrestricted server
    // substituting an unavailable operation.
    const provider = readFileSync(new URL('../docs/providers/codex.md', import.meta.url), 'utf8');
    const allowed = JSON.parse(provider.match(/^enabled_tools = (.+)$/m)![1]!) as string[];
    const restricted = (call: Call) => {
      expect(allowed).toContain(call.name);
      return ask(call);
    };
    expect(allowed).not.toContain('aurelia_framework');
    const plan = { ...scope, newName: 'label', expectedText: 'reviewName' };
    const token = { filePath: app.file, offset: html.indexOf('${reviewName}') + 2 };
    const ambiguous = await restricted({ name: 'aurelia_rename', arguments: { ...plan, ...token } });
    expect(ambiguous).toMatchObject({ selection: 'ambiguous', coverage: 'open', value: { nextCall: null } });
    expect(ambiguous.value).not.toHaveProperty('edits');
    expect(ambiguous.text).toContain('No edit plan.');
    const { explainCall } = ambiguous.value;
    expect(explainCall).toEqual({ name: 'aurelia_explain', arguments: { ...scope, ...token, projectKey: expect.any(String) } });
    expect(ambiguous.value.referencesCall).toEqual({ name: 'aurelia_rename', arguments: explainCall.arguments });
    expect(ambiguous.text.indexOf('If package review is unavailable')).toBeGreaterThan(0);
    expect(ambiguous.text.indexOf('If package review is unavailable')).toBeLessThan(ambiguous.text.indexOf('References only: {'));
    const inspected = await restricted(explainCall);
    expect(inspected.text.split(inspected.summary)).toHaveLength(2);
    expect(inspected.value).toMatchObject({ uncertainty: { category: 'let-target-unverified' }, selectedMember: null });
    expect(ambiguous.value).toMatchObject({ editBlocker: 'let-target-unverified', packagesCall: inspected.value.packagesCall });
    expect(ambiguous.text).toContain(JSON.stringify(ambiguous.value.packagesCall));
    const member = await ask({ name: 'aurelia_rename', arguments: {
      ...plan, filePath: 'first/app.ts', offset: script.indexOf('reviewName'),
    } });
    expect(member.value).toMatchObject({
      editBlocker: 'let-target-unverified', edits: [], recheckCall: null, packagesCall: inspected.value.packagesCall,
    });
    expect(member.text).toContain(JSON.stringify(member.value.packagesCall));
    const evidence = await ask(member.value.packagesCall);
    expect(evidence.value).toMatchObject({ view: 'packages', active: { packages: expect.arrayContaining([
      expect.objectContaining({ name: '@aurelia/template-compiler', build: expect.objectContaining({ state: 'unavailable' }) }),
    ]) } });
    // Both names use the very same project rule; only one changes spelling
    // between compilers. The assessment stays a matched observation.
    const compare = (offset: number, size = 1) => ask({ name: 'aurelia_migration', arguments: {
      ...scope, filePath: app.file, offset, compareTo: rc2, page: { size },
    } });
    const affected = await compare(html.indexOf('review_name.bind'));
    expect(affected.value).toMatchObject({ rows: [{ status: 'unchanged', unverifiedTarget: true }] });
    expect(affected.text).toContain('[unchanged] [not verified for rename]');
    expect(affected.summary).toContain('1 selected finding not verified for rename');
    const zero = await compare(html.indexOf('review_name.bind'), 0);
    expect(zero.value).toMatchObject({ rows: [] });
    expect(zero.text).toContain('not verified for rename');
    const stable = await compare(html.indexOf('review-title.bind'));
    expect(stable.value).toMatchObject({ rows: [{ status: 'unchanged' }] });
    expect(stable.text + JSON.stringify(stable.value)).not.toMatch(/unverifiedTarget|not verified for rename|cannot establish the target of an edit/);

    // A verified occurrence doesn't establish the whole edit when a
    // second listener's activation depends on the unverified compiler.
    const listeners = script.replace('message =', 'mark() {} print() {} message =');
    app.write('app.ts', listeners);
    const buttons = [
      '<button click.trigger:left.stop.prevent="mark()"></button>',
      '<button click.trigger:left+stop+prevent="mark()"></button>',
      '<button click.trigger:left+stop+prevent="print()"></button>',
    ].join('\n');
    app.write('app.html', buttons);
    const compiler = { editBlocker: 'listener-target-unverified', packagesCall: inspected.value.packagesCall };
    const dispute = await ask({ name: 'aurelia_rename', arguments: {
      ...scope, filePath: app.file, offset: buttons.indexOf('mark()'), newName: 'label', expectedText: 'mark',
    } });
    expect(dispute).toMatchObject({ selection: 'ambiguous', coverage: 'open', value: compiler });
    expect(dispute.value).not.toHaveProperty('edits');
    const listener = await ask(dispute.value.explainCall);
    expect(listener.value).toMatchObject({
      uncertainty: { category: 'listener-target-unverified' }, selectedMember: null, packagesCall: inspected.value.packagesCall,
    });

    // The declaration is exact. The second occurrence is still a valid
    // reference, even though the first prevents a whole-family edit.
    const proven = await ask({ name: 'aurelia_rename', arguments: {
      ...scope, filePath: 'first/app.ts', offset: listeners.indexOf('mark()'), page: { size: 0 },
    } });
    expect(proven).toMatchObject({ selection: 'exact', coverage: 'open', value: {
      ...compiler, rows: [], candidateRows: [expect.objectContaining({ source: expect.objectContaining({ start: buttons.indexOf('mark()') }) })],
    } });
    const tail = await ask(proven.value.nextCall);
    expect(tail.value.rows).toContainEqual(expect.objectContaining({
      source: expect.objectContaining({ start: buttons.lastIndexOf('mark()') }),
    }));
    expect(tail.value).toMatchObject(compiler);
    expect(tail.text).toContain(JSON.stringify(compiler.packagesCall));
    expect(tail.value).not.toHaveProperty('edits');
    expect(tail.text).not.toContain('Add newName');
    const rename = (expectedText: string) => restricted({ name: 'aurelia_rename', arguments: {
      ...plan, expectedText, filePath: 'first/app.ts', offset: listeners.indexOf(expectedText + '()'),
    } });
    const stopped = await rename('mark');
    expect(stopped.value).toMatchObject({
      status: 'not-available', reason: 'unresolved-candidates', editBlocker: 'listener-target-unverified',
      edits: [], recheckCall: null, packagesCall: inspected.value.packagesCall,
    });
    expect(stopped.text).toContain('No edit plan.');
    expect(stopped.text).toContain('No rename to "label"');
    expect(stopped.text).toContain(JSON.stringify(stopped.value.packagesCall));
    const recovered = await restricted(stopped.value.referencesCall);
    expect(recovered).toMatchObject({ selection: 'exact', coverage: 'open', value: compiler });
    expect(recovered.value.rows).toEqual(tail.value.rows);
    expect(recovered.value).not.toHaveProperty('referencesCall');
    expect(recovered.value).not.toHaveProperty('edits');
    expect(readFileSync(app.file, 'utf8')).toBe(buttons);
    const safe = await rename('print');
    expect(safe.value).toMatchObject({ status: 'available', editCount: 2, recheckCall: expect.any(Object) });
    expect(safe.value).not.toHaveProperty('packagesCall');
  } finally { await client.close(); rmSync(workspaceRoot, { recursive: true, force: true }); }
}, 90_000);

test('rejects a manifest edit during framework review projection', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-mcp-stale-'));
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  try {
    const { manifest } = writeProject(path.join(workspaceRoot, 'app'), rc1);
    const result = await adapter.workspaceOverview({ workspaceRoot, projectPage: { size: 5 } }, projectDetachedAureliaMcpResponse);
    const projectKey = (result.value.value as SemanticRuntimeSummary).projects[0]!.projectKey;
    await expect(adapter.projectConfigurations({ workspaceRoot, projectKey, view: 'framework', compareTo: rc2 }, () => {
      const body = JSON.parse(readFileSync(manifest, 'utf8'));
      writeFileSync(manifest, JSON.stringify({ ...body, version: rc2 }));
    })).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE' });
  } finally {
    await adapter.dispose();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);
