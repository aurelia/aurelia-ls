import { expect, test } from 'vitest';
import { conventionRules, frameworkRules } from '../src/framework/release-rules.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkPackage } from '../src/framework/versions.js';

function edge(name: string, role: SemanticFrameworkPackage['role']): SemanticFrameworkPackage {
  return {
    importer: 'main.ts', specifier: name, name, version: '2.0.0-rc.2', kind: 'value', role,
    linked: false, requested: null, manifest: null, resolvedFile: null, runtimeFile: '/bundle/' + name,
    mode: 'import', status: 'resolved',
  };
}

test('direct API use, registered Vite providers and compiler operations have independent release owners', () => {
  const plugin = edge('@aurelia/vite-plugin', 'tooling');
  const conventions = edge('@aurelia/plugin-conventions', 'tooling');
  const parser = edge('@aurelia/expression-parser', 'compiler');
  const runtime = edge('@aurelia/runtime', 'compiler');
  const api = edge('@aurelia/plugin-conventions', 'other');
  const packages = [plugin, conventions, parser, runtime];
  for (const profile of ['installed', '2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2',
    'master-af62886741', FREEZE_PROFILE, CANDIDATE_PROFILE, 'redesign-2595', 'redesign-2595-a46dfd2565'] as const) {
    const tooling = conventionRules(profile, [plugin, conventions], 'installed');
    const before = frameworkRules(profile, packages, undefined, 'installed', tooling);
    expect(before.some(row => row.id === 'conventions-file-host')).toBe(false);
    const rules = frameworkRules(profile, [...packages, api], undefined, 'installed', tooling);
    const expected = profile === 'master-af62886741' || profile === FREEZE_PROFILE || profile === CANDIDATE_PROFILE
      ? 'enabled' : 'disabled';
    for (const id of ['vite-environment-mode', 'vite-hmr-command', 'vite-template-assets', 'conventions-file-host',
      'conventions-html-hook', 'conventions-hmr-mode', 'array-literal-context', 'ancestor-missing-read']) {
      expect(rules.find(row => row.id === id)?.state, profile + ': ' + id).toBe(expected);
    }
  }
  const unknown = { ...api, previewRequest: true as const };
  const clean = conventionRules('installed', [plugin, conventions], 'installed');
  const mixed = frameworkRules('installed', [...packages, unknown], undefined, 'installed', clean);
  expect(mixed.find(row => row.id === 'conventions-file-host')?.state).toBe('unknown');
  expect(mixed.find(row => row.id === 'vite-template-assets')?.state).toBe('disabled');
  const redirected = conventionRules('installed', [plugin, { ...conventions, viteRemap: 'serve' }], 'installed');
  const rules = frameworkRules('installed', [...packages, api], undefined, 'installed', redirected);
  expect(rules.find(row => row.id === 'conventions-file-host')?.state).toBe('disabled');
  expect(rules.find(row => row.id === 'vite-template-assets')?.state).toBe('unknown');
  expect(rules.find(row => row.id === 'vite-environment-mode')?.state).toBe('disabled');
});
