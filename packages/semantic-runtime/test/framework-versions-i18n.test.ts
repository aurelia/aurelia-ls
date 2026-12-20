import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/i18n-translation-binding-errors');
const projectKey = 'translations';
const file = path.join(workspaceRoot, 'src/i18n-translation-binding-errors-app.html');
const entry = path.join(workspaceRoot, 'src/main.ts');
const markup = [
  '<!-- 🌍 -->',
  '<span t="page.welcome"></span>',
  '<span t="[text]page.welcome"></span>',
  '<p t="plain"></p><p t="empty">fallback</p><p t="custom"></p><p t="nested"></p>',
  '<img t="page.welcome"><span t="[title]page.welcome"></span>',
  '<p t="[html]page.welcome"></p><span t="[prepend]page.welcome"></span><p t="[append]page.welcome"></p>',
  '<span t="[text]page.welcome;[html]plain"></span>',
  '<span t="[html]plain;[text]page.welcome"></span>',
  '<p t.bind="objectKey.viewName"></p><p t="${objectKey.viewName}"></p>',
  '<p t="page.welcome" t-params.bind="{ name: customerName }"></p>',
].join('\r\n');

const customization = `I18nConfiguration.customize(options => {
  options.initOptions = { resources: {
    en: { translation: { page: { welcome: 'Hello' }, plain: 'A < B', empty: '', nested: '<b>{{name}}</b>' } },
    de: { translation: { page: { welcome: '<b>Hallo</b>' } }, special: { custom: '<b>Andere</b>' } },
    fr: { translation: { page: { welcome: '<i>Bonjour</i>' } } }
  }};
})`;
const script = `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { I18nConfiguration } from '@aurelia/i18n';
import { I18nTranslationBindingErrorsApp } from './i18n-translation-binding-errors-app';
new Aurelia().register(StandardConfiguration, ${customization})
  .app({ host: document.body, component: I18nTranslationBindingErrorsApp }).start();`;

test('compares the i18n text writer only for rendered targets with static tag-shaped catalog candidates', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, script);
  overlay.write(file, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projects: [{ rootDir: workspaceRoot, projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const review = () => runtime.frameworkReport({ projectKey, compareTo: 'master-af62886741' }).value;
  const rule = 'i18n-text';
  try {
    const report = review();
    const changes = report.changes.filter(row => row.rule === rule);
    expect(changes.map(row => markup.slice(row.start, row.end))).toEqual(['t="page.welcome"', 't="[text]page.welcome"']);
    for (const change of changes) {
      expect(change.filePath).toBe(file);
      expect(change.before).toContain('parsed as HTML');
      expect(change.after).toContain('literal text');
      expect(change.after).toContain('(de, fr)');
      expect(change.after).not.toMatch(/Hallo|Bonjour|\[html\]/);
    }

    // Same template and keys; changing only catalog values must retire the explanation.
    overlay.write(entry, script.replace('<b>Hallo</b>', 'Hallo').replace('<i>Bonjour</i>', 'Bonjour'));
    expect(review().active.observations.filter(row => row.rule === rule)).toEqual([]);
    overlay.write(entry, script.replace('<b>Hallo</b>', 'Tom &amp; Mary').replace('<i>Bonjour</i>', '&#x26;'));
    expect(review().changes.filter(row => row.rule === rule)).toEqual(changes);
    overlay.write(entry, script.replace('<b>Hallo</b>', 'Tom & Mary').replace('<i>Bonjour</i>', 'A &bogus;'));
    expect(review().active.observations.filter(row => row.rule === rule)).toEqual([]);
    // The catalog for completion may include this call; it does not supply the registered renderer.
    overlay.write(entry, script.replace(customization, 'I18nConfiguration') + '\n' + customization + ';');
    expect(review().active.observations.filter(row => row.rule === rule)).toEqual([]);
    overlay.write(entry, script);
    expect(review().changes.filter(row => row.rule === rule)).toEqual(changes);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 90_000);

test('review HTML comments and escaped interpolation only at their admitted text consumers', async () => {
  const sources = new MutableProjectSourceOverlay();
  const catalog = script.replace("plain: 'A < B'", "plain: 'A<!-- row -->B', name: 'Hello {{name}}', raw: '{{- name}}'");
  const text = '<p t="name" t-params.bind="{ name: customerName }"></p>';
  const cases = [
    '<p t="plain"></p>', text,
    '<p t="name"></p>',
    '<p t="[html]name" t-params.bind="{ name: customerName }"></p>',
    '<p t="[prepend]name" t-params.bind="{ name: customerName }"></p>',
    '<p t="[title]name" t-params.bind="{ name: customerName }"></p>',
    '<p t="raw" t-params.bind="{ name: customerName }"></p>',
  ].join('\n');
  sources.write(entry, catalog);
  sources.write(file, cases);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projects: [{ rootDir: workspaceRoot, projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  const changes = () => runtime.frameworkReport({ projectKey, compareTo: 'freeze-5ca34bb1f0' })
    .value.changes.filter(r => r.rule === 'i18n-text');
  try {
    expect(changes().map(r => [r.filePath, cases.slice(r.start, r.end)])).toEqual([[file, 't="plain"'], [file, 't="name"']]);
    expect(changes()[1]?.before).toContain('parsed as HTML');
    expect(changes()[1]?.after).toContain('escaped');
    expect(changes()[1]?.after).toContain('literal text');
    sources.write(entry, catalog.replace('resources: {', 'interpolation: { escapeValue: false }, resources: {'));
    expect(changes()).toHaveLength(0);
    sources.write(entry, catalog.replace('{{name}}', 'customer'));
    expect(changes().map(r => cases.slice(r.start, r.end))).toEqual(['t="plain"']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
