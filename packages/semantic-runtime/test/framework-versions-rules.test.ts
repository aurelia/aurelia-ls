import { expect, test } from 'vitest';
import { targetsNativeTextContent } from '../src/template/template-compiler-text-instruction-staging.js';
import { frameworkRules, selectFramework } from '../src/framework/release-rules.js';
import {
  frameworkRuleEnabled, SEMANTIC_FRAMEWORK_TARGETS, selectRouterTarget,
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
