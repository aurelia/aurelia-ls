import path from 'node:path';
import { expect, test } from 'vitest';
import { targetsNativeTextContent } from '../src/template/template-compiler-text-instruction-staging.js';
import { conventionRules, frameworkRules, selectFramework, withRegisteredRouter } from '../src/framework/release-rules.js';
import {
  frameworkRuleEnabled, isFrameworkPreviewRequest, isRouterRedesignProfile, SEMANTIC_FRAMEWORK_TARGETS, selectRouterTarget,
  type SemanticFrameworkPackage,
} from '../src/framework/versions.js';

function edge(name: string, version: string): SemanticFrameworkPackage {
  return {
    importer: 'main.ts', specifier: name, name, version, kind: 'value', role: 'compiler',
    linked: false, requested: '^2.0.0-rc.0', manifest: null, resolvedFile: null, runtimeFile: null,
    mode: 'import', status: 'resolved',
  };
}
const compiler = '@aurelia/template-compiler';
const html = '@aurelia/runtime-html';

test.each(['unrecognized', 'conflict', 'matched', 'unavailable'] as const)('build %s constrains the owner, not the project', state => {
  const rc = '2.0.0-rc.2';
  const matches = state === 'matched' ? ['2.0.0-rc.1', rc] : state === 'conflict' ? ['2.0.0-rc.1'] : [];
  const packages = [{ ...edge(compiler, rc), build: { state, matches, reason: 'control' } }, edge(html, rc)];
  const active = selectFramework('installed', packages);
  const blocked = state === 'conflict' || state === 'unrecognized';
  expect(active.rules.find(r => r.id === 'let-underscores')?.state).toBe(blocked ? 'unknown' : 'enabled');
  expect(active.rules.find(r => r.id === 'native-text')?.state).toBe(blocked ? 'unknown' : 'disabled');
  expect(active.rules.find(r => r.id === 'keyboard-z')?.state).toBe('enabled');
  expect(selectFramework('master-af62886741', packages).rules.find(r => r.id === 'native-text')?.state).toBe('enabled');
  expect(selectFramework('redesign-2595', packages).rules.find(r => r.id === 'native-text')?.state)
    .toBe(blocked ? 'unknown' : 'disabled');
});

test.each(['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const)('installed and proposed rule owners agree on %s', version => {
  const tool = (name: string) => ({ ...edge(name, version), role: 'tooling' as const, runtimeFile: '/vite/' + name });
  const other = (name: string) => ({ ...edge(name, version), role: 'other' as const });
  const packages = [
    edge(compiler, version), edge(html, version), edge('@aurelia/runtime', version),
    edge('@aurelia/expression-parser', version), other('@aurelia/kernel'),
    tool('@aurelia/vite-plugin'), tool('@aurelia/plugin-conventions'),
    other('@aurelia/ui-virtualization'), other('@aurelia/validation'), other('@aurelia/dialog'), other('@aurelia/i18n'),
  ];
  const active = withRegisteredRouter(selectFramework('installed', packages), version, null);
  const controls = selectFramework(version, packages);
  expect(active.rules.map(r => [r.id, r.state])).toEqual(controls.rules.map(r => [r.id, r.state]));
  expect(active.rules.some(r => r.state === 'unknown')).toBe(false);
  const state = (id: string) => active.rules.find(rule => rule.id === id)?.state;
  for (const id of ['compose-flush-mode', 'router.load-receiver', 'computed-method', 'validation-typed-rules', 'vite-explicit-html']) {
    expect(state(id)).toBe(version === '2.0.0-rc.0' ? 'disabled' : 'enabled');
  }
  for (const id of [
    'di-interface-error', 'virtual-repeat-gap', 'vite-command-html', 'router.path-normalization', 'router.encoded-residue',
    'router.empty-parent', 'router.hash-root', 'router.cancel-context', 'router.node-title',
  ]) {
    expect(state(id)).toBe(version === '2.0.0-rc.2' ? 'enabled' : 'disabled');
  }
});

test('direct comparison does not imply a union of adjacent upgrades', () => {
  const pkg = { ...edge('@aurelia/compat-v1', '2.0.0-rc.0'), kind: 'type' as const, role: 'other' as const };
  const states = (['installed', '2.0.0-rc.1', '2.0.0-rc.2'] as const).map(profile =>
    frameworkRules(profile, [pkg]).find(rule => rule.id === 'compat-computed-from-types')?.state);
  expect(states).toEqual(['disabled', 'enabled', 'disabled']);
});

test('do not borrow a plugin, runtime or declaration from an unrelated owner', () => {
  const v1 = '2.0.0-rc.1', v2 = '2.0.0-rc.2';
  const vite = { ...edge('@aurelia/vite-plugin', v2), role: 'tooling' as const, runtimeFile: '/vite/plugin' };
  const conventions = { ...edge('@aurelia/plugin-conventions', v1), role: 'tooling' as const, runtimeFile: '/vite/pair' };
  const rules = conventionRules('installed', [vite, conventions], 'installed');
  expect(rules.find(r => r.id === 'vite-command-html')?.state).toBe('enabled');
  expect(rules.find(r => r.id === 'vite-explicit-html')?.state).toBe('unknown');
  const active = frameworkRules('installed', [
    { ...edge('@aurelia/runtime', v2), role: 'router' },
    { ...edge('@aurelia/runtime', v1), role: 'other' },
    { ...edge('@aurelia/dialog', v2), role: 'other', kind: 'type' },
    { ...edge('@aurelia/ui-virtualization', v2), role: 'other', kind: 'type' },
  ]);
  expect(active.find(r => r.id === 'queue-configuration')?.state).toBe('disabled');
  expect(active.find(r => r.id === 'dialog-when-closed')?.state).toBe('enabled');
  expect(active.find(r => r.id === 'virtual-repeat-gap')).toBeUndefined();
  expect(active.find(r => r.id === 'validation-email-deprecated')).toBeUndefined();
});

test('only an explicit preview host contradicts the advertised release, not URLs in general or aliases', () => {
  for (const request of [
    'https://pkg.pr.new/@aurelia/router@2595',
    'https://user:token@PKG.PR.NEW/aurelia/aurelia/@aurelia/runtime-html@95ee0f2',
    'http://pkg.pr.new./aurelia@branch',
  ]) expect(isFrameworkPreviewRequest(request)).toBe(true);
  for (const request of [
    null, '2.0.0-rc.2', 'npm:@aurelia/router@2.0.0-rc.2', 'workspace:*', 'file:../pkg.pr.new',
    'https://registry.npmjs.org/aurelia/-/aurelia-2.0.0-rc.2.tgz',
    'https://pkg.pr.new.invalid/aurelia', 'https://pkg.pr.new@example.org/foo', 'https://',
  ]) expect(isFrameworkPreviewRequest(request)).toBe(false);
  const resolved = edge(compiler, '2.0.0-rc.2');
  const preview = { ...resolved, previewRequest: true as const };
  const selection = selectFramework('installed', [resolved, { ...preview, kind: 'type' }]);
  expect(selection.rules.find(rule => rule.id === 'let-underscores')?.state).toBe('enabled');
  expect(selection.summary).not.toContain('PR build');
  expect(selectFramework('redesign-2595', [preview]).rules.find(rule => rule.id === 'let-underscores')?.state)
    .toBe('unknown');
});

test('equal versions do not prove one installation; aliases and conditional entries need not mean two', () => {
  const esm = {
    ...edge(compiler, '2.0.0-rc.2'),
    manifest: path.resolve('a/package.json'), runtimeFile: path.resolve('a/index.mjs'),
  };
  const cjs = { ...esm, specifier: 'compiler-alias', mode: 'require' as const, runtimeFile: path.resolve('a/index.cjs') };
  const other = { ...esm, manifest: path.resolve('b/package.json'), runtimeFile: path.resolve('b/index.mjs') };
  const single = selectFramework('installed', [esm, cjs]);
  const mixedTypes = selectFramework('installed', [esm, cjs, { ...other, kind: 'type', version: '2.0.0-rc.1' }]);
  expect(mixedTypes.summary).not.toContain('multiple physical');
  expect(mixedTypes.summary).not.toContain('Mixed');
  // The other package affects the declaration claim, not either runtime entry.
  expect(mixedTypes.rules.filter((rule, i) => rule.state !== single.rules[i]?.state)).toEqual([
    expect.objectContaining({ id: 'compiler-result-types', state: 'unknown' }),
  ]);
  expect(single.rules.find(rule => rule.id === 'compiler-result-types')?.state).toBe('disabled');
  expect(single.summary).not.toContain('multiple physical');
  expect(single.summary).not.toContain('Mixed');
  expect(single.summary).toContain('runtime module identity');
  const multiple = selectFramework('installed', [esm, cjs, other]);
  expect(multiple.summary).toContain('multiple physical copies of ' + compiler);
  expect(multiple.rules).toEqual(single.rules);
  expect(frameworkRuleEnabled(multiple.rules, 'let-underscores', false)).toBe(true);
});

test('installed rules spend the package that implements each operation, not a highest or first version', () => {
  const skew = [edge(compiler, '2.0.0-rc.1'), edge(html, '2.0.0-rc.2')];
  for (const packages of [skew, [...skew].reverse()]) {
    const { rules } = selectFramework('installed', packages);
    expect(frameworkRuleEnabled(rules, 'let-underscores', true)).toBe(false);
    expect(rules.find(row => row.id === 'native-text')?.state).toBe('unknown');
    expect(rules.find(row => row.id === 'array-result-reconnect')?.state).toBe('disabled');
    expect(rules.find(row => row.id === 'optional-ancestor')?.state).toBe('unknown');
  }
});

test('preview identity is pinned, and the router proposal is an overlay, not a compiler target', () => {
  const packages = [edge(compiler, '2.0.0-rc.2'), edge(html, '2.0.0-rc.2')];
  const installed = selectFramework('installed', packages);
  const master = selectFramework('master-af62886741', packages);
  const proposal = selectFramework('redesign-2595', packages, master.profile);
  expect(master.revision).toBe('af62886741e5f4fbf6a7ca386565c163cd03e374');
  expect(proposal.revision).toBe('1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423');
  expect(master.packages).toBe(packages);
  expect(frameworkRuleEnabled(installed.rules, 'native-text', true)).toBe(false);
  expect(frameworkRuleEnabled(master.rules, 'native-text', false)).toBe(true);
  expect(frameworkRuleEnabled(master.rules, 'router.link', true)).toBe(false);
  expect(frameworkRuleEnabled(proposal.rules, 'router.link', false)).toBe(true);
  expect(frameworkRuleEnabled(proposal.rules, 'native-text', false)).toBe(true);
  expect(frameworkRuleEnabled(selectFramework('redesign-2595', packages).rules, 'native-text', true)).toBe(false);
  expect(selectFramework('installed', packages)).toEqual(installed);
  expect(selectRouterTarget('2.0.0-rc.2', 'installed')).toBe('2.0.0-rc.2');
  expect(selectRouterTarget('2.0.0-rc.2-dev', 'installed')).toBeNull();
});

test('advancing the router proposal leaves the original pin and non-router behavior intact', () => {
  const packages = [edge(compiler, '2.0.0-rc.2'), edge(html, '2.0.0-rc.2')];
  const old = 'redesign-2595';
  const next = 'redesign-2595-a46dfd2565';
  const original = selectFramework(old, packages, 'master-af62886741');
  const corrected = selectFramework(next, packages, 'master-af62886741');
  expect(corrected.revision).toBe('a46dfd25650105672933a1769d71f0c33fce3a5c');
  expect(corrected.rules.filter((rule, i) => rule.state !== original.rules[i]?.state).map(rule => rule.id))
    .toEqual(['router.disabled-href-literal']);
  expect(frameworkRuleEnabled(corrected.rules, 'router.disabled-href-literal', false)).toBe(true);
  expect(frameworkRuleEnabled(original.rules, 'router.disabled-href-literal', true)).toBe(false);
  expect(frameworkRuleEnabled(corrected.rules, 'native-text', false)).toBe(true);
  for (const [target, base] of [[next, old], [old, next]] as const) {
    expect(isRouterRedesignProfile(target)).toBe(true);
    expect(selectFramework(target, packages, base)).toEqual(selectFramework(target, packages));
    expect(selectRouterTarget('2.0.0-rc.2', target)).toBe(target);
  }
  expect(isRouterRedesignProfile('redesign-2595-next')).toBe(false);
  expect(isRouterRedesignProfile('master-af62886741')).toBe(false);
});

test('a simulated partial release can change exactly one cell without inheriting the development branch', () => {
  const simulated = '0.0.0-test.42';
  const packages = [edge(compiler, simulated), edge(html, simulated)];
  expect(SEMANTIC_FRAMEWORK_TARGETS).not.toContain(simulated);
  const before = frameworkRules('installed', packages);
  const after = frameworkRules('installed', packages, new Map([[simulated, { 'native-text': true }]]));
  expect(before.every(row => row.state === 'unknown')).toBe(true);
  expect(after.filter(row => row.state !== 'unknown').map(row => row.id)).toEqual(['native-text']);
  expect(frameworkRuleEnabled(after, 'native-text', false)).toBe(true);
  const world = { compilerTarget: 'rc2', frameworkRules: after } as const;
  const title = { tagName: 'title', namespace: 'html' } as const;
  expect(targetsNativeTextContent({ ...world, frameworkRules: before }, title, false)).toBe(false);
  expect(targetsNativeTextContent(world, title, false)).toBe(true);
  expect(targetsNativeTextContent(world, title, true)).toBe(false);
  expect(targetsNativeTextContent(world, { ...title, namespace: 'svg' }, false)).toBe(false);
  expect(targetsNativeTextContent(world, { ...title, tagName: 'p' }, false)).toBe(false);
  expect(frameworkRules('installed', packages)).toEqual(before);
});
