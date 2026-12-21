import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkTarget } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { IterateBindingInstruction } from '../src/template/instruction-ir.js';
import { IterateBinding } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/ui-virtualization-template-controller');
const entry = path.join(workspaceRoot, 'src/main.ts');
const view = path.join(workspaceRoot, 'src/ui-virtualization-app.html');

const pluginCalls = `
import type { DialogOpenPromise as Open } from '@aurelia/dialog';
import type { VirtualRepeat as Rows } from '@aurelia/ui-virtualization';
export type Repeater = Rows;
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
  'item of products; gap: 0; variable-height: true',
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
  // The pressure fixture normally supplies its own ambient class. Select
  // the actual declaration here and restore the local shadow below.
  const shim = path.join(workspaceRoot, 'src/aurelia-ui-virtualization.d.ts');
  overlay.write(shim, '');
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
      const email = sites.find(row => row.rule === 'validation-email-deprecated');
      expect(email?.message).toContain('declaration');
      expect(email?.message).not.toContain('warns in development');
      expect(labels('dialog-when-closed')).toEqual(["'whenClosed'", 'whenClosed']);
      expect(labels('virtual-repeat-gap')).toEqual([declarations[0]]);
      expect(labels('virtual-repeat-measurement')).toEqual([declarations[1]]);
      expect(labels('virtual-repeat-observation')).toEqual([...declarations].sort());
      expect(labels('virtual-repeat-detach')).toEqual([...declarations].sort());
      expect(labels('virtual-repeat-types')).toEqual(['VirtualRepeat']);
      const rows = assessFrameworkMigration(answer).rows.filter(row => plugin.test(row.rule));
      expect(rows).toHaveLength(sites.length);
      for (const site of sites) {
        const enabled = site.rule === 'virtual-repeat-types' ? compareTo !== '2.0.0-rc.2'
          : site.rule === 'virtual-repeat-detach' ? compareTo === FREEZE_PROFILE
          : site.rule === 'validation-typed-rules' ? compareTo !== '2.0.0-rc.0'
          : compareTo === '2.0.0-rc.2' || compareTo === FREEZE_PROFILE;
        expect(site.state).toBe('known');
        expect(site.value).toBe(enabled ? 'enabled' : 'disabled');
        const enabledInRc2 = site.rule !== 'virtual-repeat-types' && site.rule !== 'virtual-repeat-detach';
        expect(rows.find(row => row.rule === site.rule && row.source?.start === site.start)?.status)
          .toBe(enabled === enabledInRc2 ? 'unchanged' : 'changed');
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
      .toEqual(Array(9).fill('unknown'));
    expect(review.rows.find(row => row.rule === 'validation-email-deprecated')?.status).toBe('changed');
    expect(app.isCurrent()).toBe(false);

    // An unused import is not a registration. Keep the declaration contract visible.
    overlay.write(entry, script.replace('StandardConfiguration, DefaultVirtualizationConfiguration', 'StandardConfiguration'));
    const unregistered = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.0' }).value;
    for (const side of [unregistered.active, unregistered.proposed!]) {
      expect(side.observations.filter(site => site.rule.startsWith('virtual-repeat-')).map(site => site.rule))
        .toEqual(['virtual-repeat-types']);
      expect(side.observations.some(site => site.rule === 'dialog-when-closed')).toBe(true);
    }
    overlay.write(shim, readFileSync(shim, 'utf8'));
    const shadowed = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    expect(shadowed.active.observations.some(site => site.rule === 'virtual-repeat-types')).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('type-only imports and re-exports review the exact renderer without selecting a plugin runtime', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const script = readFileSync(entry, 'utf8') + `
    import type { StateBindingInstructionRenderer as State } from '@aurelia/state';
    export type { DispatchBindingInstructionRenderer as Dispatch } from '@aurelia/state';
    import type { TranslationBindBindingRenderer, TranslationBindingRenderer } from '@aurelia/i18n';
    export type Renderers = [typeof State, typeof TranslationBindBindingRenderer, typeof TranslationBindingRenderer];
    class StateBindingInstructionRenderer {}
  `;
  overlay.write(entry, script);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const report = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE });
    expect(report.value.active.rules.some(r => r.id === 'i18n-text')).toBe(false);
    const types = assessFrameworkMigration(report).rows.filter(row => row.rule.endsWith('-renderer-types'));
    expect(types.map(row => [row.status, row.area, script.slice(row.source!.start, row.source!.end)])).toEqual([
      ['changed', 'declarations', 'StateBindingInstructionRenderer'],
      ['changed', 'declarations', 'DispatchBindingInstructionRenderer'],
      ['changed', 'declarations', 'TranslationBindBindingRenderer'],
    ]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

// The link: packages under aurelia/ are siblings, not an installed
// validation dependency graph. Give validation-html its real dependency
// without borrowing a global checkout alias or changing either checkout.
function installValidationFixture(root: string) {
  const local = path.resolve(import.meta.dirname, '../node_modules/@aurelia');
  const scope = path.join(root, 'node_modules/@aurelia');
  mkdirSync(scope, { recursive: true });
  for (const name of ['runtime-html', 'ui-virtualization', 'kernel', 'dialog', 'validation', 'fetch-client']) {
    symlinkSync(realpathSync.native(path.join(local, name)), path.join(scope, name), 'junction');
  }
  const html = path.join(scope, 'validation-html');
  const source = realpathSync.native(path.join(local, 'validation-html'));
  mkdirSync(html);
  copyFileSync(path.join(source, 'package.json'), path.join(html, 'package.json'));
  cpSync(path.join(source, 'dist'), path.join(html, 'dist'), { recursive: true });
  copyFileSync(path.join(workspaceRoot, 'tsconfig.json'), path.join(root, 'tsconfig.json'));
  cpSync(path.join(workspaceRoot, 'src'), path.join(root, 'src'), { recursive: true });
}

test('review each plugin at its owned use, not a local namesake, opaque body, inactive configuration or an explicit header', async ({ onTestFinished }) => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-validation-app-'));
  onTestFinished(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  installValidationFixture(workspaceRoot);
  const entry = path.join(workspaceRoot, 'src/main.ts');
  const view = path.join(workspaceRoot, 'src/ui-virtualization-app.html');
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
  client.get('/encoded', { method: 'POST', headers: { Accept: 'application/json' }, body: form });
  client.fetch('/no-method', { body: form });
  client.fetch('/get', { method: 'GET', body: form });
  client.patch('/explicit', form, { headers: { 'CONTENT-TYPE': 'application/custom' } });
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
    expect(labels('fetch-body-content-type')).toEqual(['form', 'new URLSearchParams()', 'form']);
    expect(rows.filter(row => row.rule === 'fetch-body-content-type').map(row => row.source!.start))
      .toEqual([script.indexOf("form);"), script.indexOf('new URLSearchParams()'), script.indexOf("form });")]);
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

test('retry limits follow the request replacement on this configuration, not every retry policy', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const script = readFileSync(entry, 'utf8') + `
import { HttpClient, type HttpClientConfiguration } from '@aurelia/fetch-client';
import { factory, resolve } from '@aurelia/kernel';
// 🔐 Refresh auth on each attempt.
declare const token: string;
const client = resolve(factory(HttpClient));
client().configure(c => c.withInterceptor({
  request(req) {
    const headers = new Headers(req.headers);
    headers.set('Authorization', 'Bearer ' + token);
    return new Request(req, { headers });
  }
}).rejectErrorResponses().withRetry({ maxRetries: 1 }));
client().configure(settings => {
  settings.withInterceptor({ request: async r => r.clone() });
  settings.useStandardConfiguration();
  return settings.withRetry();
});
client().configure(c => c.withInterceptor({ request: r => Promise.resolve(r.clone()) })['withRetry']({ maxRetries: 2 }));

client().configure(c => c.withRetry({ maxRetries: 1, beforeRetry: r => r.clone() }));
client().configure(c => c.withInterceptor({ request(r) { r.headers.set('X-App', token); return r; } }).withRetry());
client().configure(c => c.withInterceptor({ response: r => r.clone() }).withRetry());
client().configure(c => c.withInterceptor({ request: () => new Response() }).withRetry());
client().configure(c => c.withInterceptor({ request: r => r.clone() }).withRetry({ maxRetries: 0 }));
client().configure(c => c.withInterceptor({ request: r => r.clone() }).withRetry({ maxRetries: 1, doRetry: () => false }));
declare const other: HttpClientConfiguration;
client().configure(c => {
  other.withInterceptor({ request: r => r.clone() });
  c.withRetry();
});
client().configure(c => {
  if (token) c.withInterceptor({ request: r => r.clone() });
  c.withRetry();
});
declare const override: { request?(r: Request): Request };
client().configure(c => c.withInterceptor({ request: r => r.clone(), ...override }).withRetry());
function local(Request: typeof globalThis.Request) {
  client().configure(c => c.withInterceptor({ request: r => new Request(r) }).withRetry());
}
const fake = { withInterceptor(_: unknown) { return this; }, withRetry() {} };
fake.withInterceptor({ request: (r: Request) => r.clone() }).withRetry();
// Invalid order has a separate configuration diagnostic, not this migration.
client().configure(c => c.withRetry().withInterceptor({ request: r => r.clone() }));
`;
  overlay.write(entry, script);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const rule = 'fetch-retry-replacement-budget';
    const compare = (compareTo: SemanticFrameworkTarget, selected = rule) => {
      const report = runtime.frameworkReport({ projectKey, compareTo });
      return assessFrameworkMigration(report).rows.filter(row => row.source && row.rule === selected);
    };
    const expected = ['withRetry({ maxRetries: 1 }', 'withRetry();', "'withRetry'"].map(anchor => {
      const start = script.indexOf(anchor);
      return { filePath: entry, start, end: start + anchor.split('(')[0]!.length };
    });
    const forward = compare(CANDIDATE_PROFILE);
    expect(forward.map(row => row.source)).toEqual(expected);
    for (const row of forward) {
      expect(row.status).toBe('changed');
      expect(row.before).toContain('URL');
      expect(row.after).toContain('maxRetries');
    }
    const freeze = compare(FREEZE_PROFILE);
    expect(freeze.map(row => row.before)).toEqual(forward.map(row => row.before));
    for (const row of freeze) {
      expect(row.status).toBe('changed');
      expect(row.after).toContain('reset');
    }
    const manifest = path.join(workspaceRoot, 'package.json');
    overlay.write(manifest, JSON.stringify({
      private: true, dependencies: { '@aurelia/fetch-client': 'https://pkg.pr.new/@aurelia/fetch-client@review' },
    }));
    expect(compare(CANDIDATE_PROFILE).map(row => row.status)).toEqual(expected.map(() => 'unknown'));
    overlay.write(manifest, JSON.stringify({ private: true, type: 'module' }));
    const profile = path.join(workspaceRoot, 'aurelia.project.json');
    overlay.write(profile, JSON.stringify({ version: 2, frameworkProfile: CANDIDATE_PROFILE }));
    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const) {
      const rollback = compare(target);
      expect(rollback.map(row => row.source)).toEqual(expected);
      expect(rollback.map(row => row.status)).toEqual(expected.map(() => 'changed'));
      expect(rollback.map(row => row.before)).toEqual(forward.map(row => row.after));
      expect(rollback.map(row => row.after)).toEqual(target === FREEZE_PROFILE
        ? freeze.map(row => row.after) : forward.map(row => row.before));
    }
    expect(compare(CANDIDATE_PROFILE).map(row => row.status)).toEqual(expected.map(() => 'unchanged'));
    // The policy for aborts and default methods did not change between previews.
    const policy = compare(FREEZE_PROFILE, 'fetch-retry');
    expect(policy.length).toBeGreaterThan(expected.length);
    expect(policy.every(row => row.status === 'unchanged')).toBe(true);
    overlay.write(entry, script.replace('async r => r.clone()', 'async r => r'));
    expect(compare(FREEZE_PROFILE)).toHaveLength(2);
    overlay.write(entry, script);
    expect(compare(FREEZE_PROFILE).map(row => row.source)).toEqual(expected);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('validate compares full result sets, while local options override a registered hybrid default', async () => {
  const sources = new MutableProjectSourceOverlay();
  const configuration = 'ValidationHtmlConfiguration.customize(options => { options.DefaultTrigger = ValidationTrigger.changeOrBlur; })';
  const script = readFileSync(entry, 'utf8').replace('DefaultVirtualizationConfiguration)',
    'DefaultVirtualizationConfiguration, ' + configuration + ')') + `
import { IValidationController, ValidationHtmlConfiguration, ValidationTrigger } from '@aurelia/validation-html';
import { resolve } from '@aurelia/kernel';
const ctl = resolve(IValidationController);
declare const choose: {};
function submit(undefined: object) {
  ctl.validate(undefined);
}
ctl.validate();
ctl.validate(undefined);
ctl.validate(void 0);
ctl.validate({});
ctl.validate({ object: undefined });
ctl.validate({ object: {} });
ctl.validate({ ...choose });
ctl.validate({ objectTag: 'row' });
`;
  const markup = [
    '<input value.two-way="product.label & validate">',
    '<input value.two-way="product.label & validate:\'changeOrFocusout\'">',
    '<input value.two-way="product.label & validate:\'blur\'">',
    '<input value.two-way="product.label & validate:trigger">',
  ].join('\n');
  sources.write(entry, script);
  sources.write(view, markup);
  const runtime = await createSemanticRuntime({ workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)) });
  try {
    const { projectKey } = runtime.workspace.projects[0]!;
    const sites = (id: string) => assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }))
      .rows.filter(row => row.source && row.rule === id).sort((a, b) => a.source!.start - b.source!.start);
    const results = sites('validation-object-results');
    expect(results.map(row => [row.source!.filePath, row.source!.start, row.status])).toEqual([
      'validate();', 'validate(undefined);\nctl', 'validate(void', 'validate({});', 'validate({ object: undefined',
    ].map(term => [entry, script.indexOf(term), 'changed']));
    expect(results[3]!.after).toContain('retained');
    expect(results[0]!.review).toContain('twice');

    const triggers = () => sites('validation-object-trigger').map(row => [row.source!.filePath, row.source!.start, row.status]);
    const explicit = [view, markup.indexOf("validate:'changeOrFocusout'"), 'changed'];
    const hybrid = [[view, markup.indexOf('validate'), 'changed'], explicit];
    expect(triggers()).toEqual(hybrid);
    sources.write(entry, script.replace('ValidationTrigger.changeOrBlur', "'changeOrFocusout'"));
    expect(triggers()).toEqual(hybrid);
    sources.write(entry, script.replace('ValidationTrigger.changeOrBlur', 'ValidationTrigger.focusout'));
    expect(triggers()).toEqual([explicit]);
    sources.write(entry, script.replace(configuration, 'ValidationHtmlConfiguration') + '\n' + configuration + ';');
    expect(triggers()).toEqual([explicit]);
    sources.write(entry, script.replace('options.DefaultTrigger', 'if (Math.random()) options.DefaultTrigger'));
    expect(triggers()).toEqual([explicit]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test.each(['installed', FREEZE_PROFILE] as const)(
  'variable dimensions have a buffer risk even with no gap: %s', async frameworkProfile => {
    const sources = new MutableProjectSourceOverlay();
    const rows = [
      'row of products; variable-height: true',
      'row of products; variable-width: 1; layout: horizontal',
      'row of products; variable-height: false',
      'row of products; variable-width: true',
      'row of products; variable-height: true; layout: horizontal',
      'row of products; variable-height.bind: unknown',
      'row of products; gap: 5; gap.bind: 20',
    ];
    const html = rows.map(row => '<div virtual-repeat.for="' + row + '"></div>').join('\n');
    sources.write(view, html);
    sources.write(path.join(workspaceRoot, 'aurelia.project.json'),
      JSON.stringify({ version: 2, frameworkProfile }));
    const runtime = await createSemanticRuntime({ workspaceRoot,
      projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)) });
    try {
      const projectKey = runtime.workspace.projects[0]!.projectKey;
      for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const) {
        const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
        const measurements = review.rows.filter(r => r.source && r.rule === 'virtual-repeat-measurement');
        const status = compareTo === '2.0.0-rc.2' || compareTo === FREEZE_PROFILE ? 'unchanged' : 'changed';
        expect(measurements.map(r => [r.source!.filePath, html.slice(r.source!.start, r.source!.end), r.status]))
          .toEqual([[view, rows[0], status], [view, rows[1], status]]);
        for (const row of measurements) {
          expect(row.before).toContain('trailing spacer');
          expect(row.after).toContain(status === 'changed' ? 'earlier repeater' : 'trailing spacer');
        }
        const gap = review.rows.filter(row => row.source && row.rule === 'virtual-repeat-gap');
        expect(gap.map(row => row.status)).toEqual(['unknown']);
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  }, 90_000);
