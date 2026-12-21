import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

const config = 'aurelia.project.json';
const pin = 'master-af62886741';

function client(workspaceRoot: string) {
  const sessions = new SemanticRuntimeSessionRegistry();
  const menu = aureliaTaskOperations(sessions);
  const call = async (name: string, args: object = {}) => {
    const result = await menu.find(tool => tool.name === name)!.invoke({ workspaceRoot, ...args });
    const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
    return { answer: result.structuredContent.value, descriptor: result.structuredContent.workspaceDescriptor, text };
  };
  return { call, dispose: () => sessions.disposeAll() };
}

function follow(text: string, label: string): { name: string; arguments: Record<string, unknown> } {
  const prefix = label + ' call: ';
  const line = text.split('\n').find(candidate => candidate.startsWith(prefix));
  expect(line, text).toBeDefined();
  return JSON.parse(line!.slice(prefix.length));
}

test('check the exact settings owner without an app; keep scope, fallback and native pagination through a save', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'task-settings-'));
  const api = client(root);
  const filePath = 'Tool Box/' + config;
  const scope = { projectRootHints: ['Tool Box'], excludedWorkspaceRoots: ['old'] };
  const check = (args: object) => api.call('aurelia_check', { ...scope, filePath, ...args });
  const initial = '{"$schema":"./📦.json","version":2,"frameworkProfile":"master","authoredSources":{"excludedRoots":[42]}}';
  const save = (source: string) => writeFileSync(path.join(root, filePath), source);
  try {
    for (const dir of ['old', 'Tool Box']) {
      mkdirSync(path.join(root, dir));
      writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify({ name: dir === 'old' ? 'archive' : 'tools' }));
      writeFileSync(path.join(root, dir, config), initial);
    }
    const first = await check({ page: { size: 1 } });
    const next = follow(first.text, 'Next');
    const offset = initial.indexOf('"master"');
    expect(first.answer).toMatchObject({
      result: 'answered', selection: 'exact', page: { totalRows: 2, returnedRows: 1 },
      value: {
        view: 'configuration', projectKey: 'tools', acceptedVersion: 2, applicationState: 'partial',
        frameworkProfile: 'installed', diagnosticCount: 2, nextCall: next,
        rows: [{ diagnosticKind: 'aurelia-project-config-invalid-framework-profile',
          source: { start: offset, end: offset + 8 }, message: expect.stringContaining(pin) }],
      },
    });
    expect(first.answer).not.toHaveProperty('value.templateScope');
    expect(first.text).toContain(filePath + '@' + offset);
    expect(first.text).toContain('frameworkProfile=installed');
    expect(next).toMatchObject({ name: 'aurelia_check', arguments: {
      workspaceRoot: root, projectKey: 'tools', projectRootHints: ['Tool Box'], excludedWorkspaceRoots: ['old'],
    } });
    const last = await api.call(next.name, next.arguments);
    expect(last.descriptor).toEqual(first.descriptor);
    expect(last.answer).toMatchObject({ value: {
      rows: [{ diagnosticKind: 'aurelia-project-config-invalid-excluded-root' }], nextCall: null,
    } });
    const totals = await check({ view: 'summary', page: { size: 0 } });
    expect(totals.answer).toMatchObject({ value: { rows: [], diagnosticCount: 2 } });
    const resume = follow(totals.text, 'Next');
    expect(resume.arguments).toMatchObject({ view: 'summary', page: { size: 8 } });
    expect((await api.call(resume.name, resume.arguments)).answer).toMatchObject({ page: { returnedRows: 2 } });
    for (const input of [{ projectKey: 'archive' }, { filePath: 'old/' + config }, { filePath: 'absent/' + config }]) {
      const missing = await check(input);
      expect(missing.answer).toMatchObject({ selection: 'absent', coverage: 'not-applicable' });
      expect(missing.answer).not.toHaveProperty('value.diagnosticCount');
    }
    await expect(check({ view: 'baseline' })).rejects.toThrow(/separate from app baselines/);
    await expect(check({ since: 'other' })).rejects.toThrow(/separate from app baselines/);
    save(JSON.stringify({ version: 2, frameworkProfile: pin }));
    expect((await api.call(next.name, next.arguments)).answer).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    const updated = await check({ view: 'summary' });
    expect(updated.answer).toMatchObject({ value: { applicationState: 'applied', frameworkProfile: pin, diagnosticCount: 0, rows: [] } });
    expect(updated.text).toContain('App and templates not checked');
    save('{');
    expect((await check({})).answer).toMatchObject({ value: {
      applicationState: 'rejected', acceptedVersion: null, frameworkProfile: 'installed',
    } });
  } finally { await api.dispose(); rmSync(root, { force: true, recursive: true }); }
}, 90_000);

test('an ignored override is visible next to app findings and active rules, but never counted as an app finding', async () => {
  const app = routerReviewApp();
  const api = client(app.root);
  const save = (frameworkProfile: string) => app.save(config, JSON.stringify({ version: 2, frameworkProfile }));
  try {
    save('master');
    for (const name of ['aurelia_check', 'aurelia_framework']) {
      const result = await api.call(name, { page: { size: 0 } });
      const call = follow(result.text, 'Configuration');
      expect(result.answer).toMatchObject({ value: {
        configuration: { applicationState: 'partial', diagnosticCount: 1, frameworkProfile: 'installed', unappliedSourceScope: false },
        configurationCall: call,
      } });
      expect(result.text).not.toContain('source scope did not fully apply');
      if (name === 'aurelia_check') expect(result.answer).toMatchObject({ page: { totalRows: 0 } });
      const details = await api.call(call.name, call.arguments);
      expect(details.answer).toMatchObject({ value: { rows: [{ message: expect.stringContaining(pin) }] } });
    }
    // The configuration notice must not replace the post-validation callback
    // that publishes a diagnostic baseline.
    const saved = await api.call('aurelia_check', { view: 'baseline' });
    expect(saved.answer).toHaveProperty('value.configurationCall');
    const { compareCall } = (saved.answer as { value: {
      compareCall: { name: string; arguments: Record<string, unknown> };
    } }).value;
    expect((await api.call(compareCall.name, compareCall.arguments)).answer).toMatchObject({ value: {
      comparison: 'reported', before: 0, after: 0, configuration: { diagnosticCount: 1 },
    } });
    save(pin);
    const fixed = await api.call('aurelia_framework', { page: { size: 0 } });
    expect(fixed.answer).toMatchObject({ value: { active: { profile: pin } } });
    expect(fixed.answer).not.toHaveProperty('value.configurationCall');
    expect((await api.call('aurelia_check')).text).not.toContain('Configuration call:');
  } finally { await api.dispose(); app.dispose(); }
}, 90_000);
