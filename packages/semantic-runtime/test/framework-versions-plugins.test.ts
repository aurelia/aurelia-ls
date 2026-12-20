import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { IterateBindingInstruction } from '../src/template/instruction-ir.js';
import { IterateBinding } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/ui-virtualization-template-controller');
const entry = path.join(workspaceRoot, 'src/main.ts');
const view = path.join(workspaceRoot, 'src/ui-virtualization-app.html');

const pluginCalls = `
import type { DialogOpenPromise as Open } from '@aurelia/dialog';
import type { IValidationRules, ValidationRules } from '@aurelia/validation';
declare const concrete: ValidationRules<{ count: number }>;
declare const rules: IValidationRules<{ address: string }>;
declare const dialog: Open;
concrete.ensure('count').satisfies(n => n > 0);
rules.ensure('address').email();
dialog.whenClosed();
dialog['whenClosed'](result => result.status);

// Two ordinary callbacks already contributed both results before RC.2.
dialog.whenClosed(result => result.status, () => false);
dialog.whenClosed(undefined);
const namesake = { whenClosed() {}, email() {}, satisfies() {} };
namesake.whenClosed(); namesake.email(); namesake.satisfies();
declare const ambiguous: Open | typeof namesake;
ambiguous.whenClosed();
`;
const declarations = [
  'product of products; item-height: 50; gap: 10',
  'item of products; gap: 0',
  'x of products; gap.bind: spacing',
] as const;
const markup = [
  ...declarations.map(declaration => '<div virtual-repeat.for="' + declaration + '"></div>'),
  '<div repeat.for="ignored of products; gap: 10"></div>',
].join('\n');

test('a replaced declaration cannot certify a match by retaining the package version', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'au-plugin-contracts-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'review', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  put('src/main.ts', `
    import type { DialogOpenPromise } from '@aurelia/dialog';
    import type { PropertyRule } from '@aurelia/validation';
    declare const dialog: DialogOpenPromise;
    declare const rule: PropertyRule<object, number>;
    dialog.whenClosed();
    rule.satisfies(n => n > 0);`);
  const version = '2.0.0-rc.2';
  for (const name of ['@aurelia/dialog', '@aurelia/validation']) {
    put('node_modules/' + name + '/package.json', { name, version, types: 'index.d.ts' });
  }
  const install = (old: boolean) => {
    put('node_modules/@aurelia/dialog/index.d.ts', `
      interface DialogCloseResult { status: string }
      export interface DialogOpenPromise {
        ${old ? 'whenClosed<T, U>(done?: (v: DialogCloseResult) => T, reject?: (err: unknown) => U): Promise<T | U>;'
          : 'whenClosed(): Promise<DialogCloseResult>;'}
      }`);
    put('node_modules/@aurelia/validation/index.d.ts', `
      type RuleCondition<T = object, V = any> = (value: V, object?: T) => boolean;
      export interface PropertyRule<T, V> {
        satisfies(test: RuleCondition${old ? '' : '<T, V>'}): this;
      }`);
  };
  install(false);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const inspect = () => assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: version }))
    .rows.filter(row => row.source).map(row => [row.rule, row.status]).sort();
  try {
    const original = inspect();
    expect(original).toEqual([['dialog-when-closed', 'unchanged'], ['validation-typed-rules', 'unchanged']]);
    install(true);
    expect(inspect()).toEqual([['dialog-when-closed', 'unknown'], ['validation-typed-rules', 'unknown']]);
    install(false);
    expect(inspect()).toEqual(original);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

test('compare admitted virtual iterator lowering and plugin declarations, not similarly named calls or core repeat', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const script = readFileSync(entry, 'utf8') + pluginCalls;
  overlay.write(entry, script);
  overlay.write(view, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const projectKey = app.project.projectKey;
    const plugin = /^(virtual-repeat-|validation-|dialog-)/u;
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'ui-virtualization-app')!;
    expect(resource.compilation.compiledTemplate.instructions.filter(i => i instanceof IterateBindingInstruction)).toHaveLength(3);
    expect(resource.runtimeAnalysis.runtimeRendering.bindings.filter(b => b instanceof IterateBinding)).toHaveLength(3);
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const) {
      const answer = runtime.frameworkReport({ projectKey, compareTo });
      const sites = answer.value.proposed!.observations.filter(site => plugin.test(site.rule));
      const labels = (rule: string) => sites.filter(site => site.rule === rule).map(site =>
        (site.filePath === entry ? script : markup).slice(site.start, site.end)).sort();
      expect(labels('validation-typed-rules')).toEqual(['ensure', 'satisfies']);
      expect(labels('validation-email-deprecated')).toEqual(['email']);
      expect(labels('dialog-when-closed')).toEqual(["'whenClosed'", 'whenClosed']);
      expect(labels('virtual-repeat-gap')).toEqual([declarations[0]]);
      expect(labels('virtual-repeat-observation')).toEqual([...declarations].sort());
      expect(labels('virtual-repeat-detach')).toEqual([...declarations].sort());
      const rows = assessFrameworkMigration(answer).rows.filter(row => plugin.test(row.rule));
      expect(rows).toHaveLength(sites.length);
      for (const site of sites) {
        const detach = site.rule === 'virtual-repeat-detach';
        const enabled = detach ? compareTo === FREEZE_PROFILE
          : site.rule === 'validation-typed-rules' ? compareTo !== '2.0.0-rc.0'
          : compareTo === '2.0.0-rc.2' || compareTo === FREEZE_PROFILE;
        expect(site.state).toBe('known');
        expect(site.value).toBe(enabled ? 'enabled' : 'disabled');
        expect(rows.find(row => row.rule === site.rule && row.source?.start === site.start)?.status)
          .toBe(enabled === !detach ? 'unchanged' : 'changed');
      }
      expect(app.isCurrent()).toBe(true);
    }

    // Keep an explicitly requested PR artifact open, without inferring
    // plugin behavior from the advertised version or poisoning other APIs.
    overlay.write(path.join(workspaceRoot, 'package.json'), JSON.stringify({
      private: true, type: 'module',
      dependencies: { '@aurelia/ui-virtualization': 'https://pkg.pr.new/@aurelia/ui-virtualization@review' },
    }));
    const preview = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.1' });
    const review = assessFrameworkMigration(preview);
    expect(review.rows.filter(row => row.rule.startsWith('virtual-repeat-')).map(row => row.status))
      .toEqual(Array(7).fill('unknown'));
    expect(review.rows.find(row => row.rule === 'validation-email-deprecated')?.status).toBe('changed');
    expect(app.isCurrent()).toBe(false);

    // An unused import is not a registration. Keep the declaration contract visible.
    overlay.write(entry, script.replace('StandardConfiguration, DefaultVirtualizationConfiguration', 'StandardConfiguration'));
    const unregistered = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.0' }).value;
    for (const side of [unregistered.active, unregistered.proposed!]) {
      expect(side.observations.some(site => site.rule.startsWith('virtual-repeat-'))).toBe(false);
      expect(side.observations.some(site => site.rule === 'dialog-when-closed')).toBe(true);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('review each plugin at its owned use, not a local namesake, opaque body, inactive configuration or an explicit header', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const script = readFileSync(entry, 'utf8').replace('DefaultVirtualizationConfiguration)',
    'DefaultVirtualizationConfiguration, StandardDialogs, ValidationHtmlConfiguration)') + `
import { DialogConfigurationStandard as StandardDialogs, DialogConfigurationClassic } from '@aurelia/dialog';
import { RuleWithDynamicMessage as Dynamic, BaseValidationRule } from '@aurelia/validation';
import { ValidationHtmlConfiguration, IValidationController } from '@aurelia/validation-html';
import { IHttpClient, RetryInterceptor as Retry } from '@aurelia/fetch-client';
import { resolve } from '@aurelia/kernel';
class Custom extends Dynamic { execute() { this._messageKey = 'range'; return false; } }
class Plain extends BaseValidationRule { execute() { this._messageKey = 'required'; return false; } }
class Local { _messageKey = ''; set() { this._messageKey = 'irrelevant'; } }
function submit() {
  const controller = resolve(IValidationController);
  controller.validate(); controller.validate({ object: {} });
  const client = resolve(IHttpClient);
  client.configure(c => c.withRetry());
  new Retry();
  const form = new FormData();
  client.post('/upload', form);
  client.fetch('/encoded', { method: 'POST', body: new URLSearchParams() });
  client.post('/json', '{}');
  client.put('/explicit', form, { headers: { 'Content-Type': 'text/plain' } });
  client.post(new Request('/original'), form);
  client.fetch('/opaque', { body: form, ...options });
  const local = { withRetry() {}, validate() {}, post(...args: unknown[]) {} };
  local.validate(); local.withRetry(); local.post('/upload', form);
}
declare const options: RequestInit;
`;
  const template = `
<input value.two-way="product.label & validate:'changeOrBlur'">
<input value.two-way="product.label & validate:'changeOrFocusout'">
<input value.two-way="product.label & validate:'blur'">
<input value.two-way="product.label & validate:trigger">
`;
  overlay.write(entry, script);
  overlay.write(view, template);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const projectKey = app.project.projectKey;
    const review = (compareTo: typeof FREEZE_PROFILE | 'master-af62886741' = FREEZE_PROFILE) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(row => row.source);
    const rows = review();
    const labels = (rule: string) => rows.filter(row => row.rule === rule).map(({ source, status }) => {
      expect(status).toBe('changed');
      return (source!.filePath === entry ? script : template).slice(source!.start, source!.end);
    });
    expect(labels('validation-message-key')).toEqual(['_messageKey', '_messageKey']);
    expect(labels('validation-object-results')).toEqual(['validate']);
    expect(labels('validation-object-trigger')).toEqual(['validate', 'validate']);
    expect(labels('dialog-cancel-target')).toEqual(['StandardDialogs']);
    expect(labels('fetch-retry')).toEqual(['withRetry', 'Retry']);
    expect(labels('fetch-body-content-type')).toEqual(['form', 'new URLSearchParams()']);
    expect(review('master-af62886741').filter(row => row.status === 'changed').map(row => row.rule).sort())
      .toEqual(['dialog-cancel-target', 'fetch-retry', 'fetch-retry']);

    overlay.write(entry, script.replace('StandardDialogs, ValidationHtmlConfiguration)', 'DialogConfigurationClassic)'));
    expect(review().some(row => row.rule === 'dialog-cancel-target' || row.rule === 'validation-object-trigger')).toBe(false);
    overlay.write(entry, script);
    overlay.write(path.join(workspaceRoot, 'package.json'), JSON.stringify({
      private: true, type: 'module', dependencies: { '@aurelia/validation-html': 'https://pkg.pr.new/@aurelia/validation-html@review' },
    }));
    const mixed = review();
    expect(mixed.filter(row => row.rule.startsWith('validation-object-')).map(row => row.status))
      .toEqual(['unknown', 'unknown', 'unknown']);
    expect(mixed.find(row => row.rule === 'validation-message-key')?.status).toBe('changed');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
