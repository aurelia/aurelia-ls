import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';

import {
  SemanticAppQueryKind,
  type SemanticAppDiagnosticsResult,
  type SemanticTemplateCursorInfoResult,
} from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerFrameworkInstructionType,
} from '../src/template/browser-template.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';
import { LetBindingScopeEffect } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = fileURLToPath(new URL('../fixtures/pressure/app-pattern-minimal-app/', import.meta.url));
const filePath = path.join(workspaceRoot, 'src/app.html');
const script = path.join(workspaceRoot, 'src/app.ts');
const html = [
  '<let order_id.bind="value" plain-name.bind="value" EXTRA_NAME--part="${value}" _literal_part="hello"></let>',
  '<p>${order_id}</p><p>${orderId}</p><p>${plainName}</p>',
  '<let to-binding-context full_name.bind="value"></let>',
  '<p>${full_name}</p><p>${fullName}</p>',
  '<div other_name.bind="value"></div>',
].join('\n');

// Keep the app, facade, parser, runtime and their declared dependency requests untouched.
// Only the resolved template-compiler package changed in #2446.
class CompilerInstall extends DeclarationFrameworkHost {
  constructor(private readonly version: string, inline?: string) {
    const overlay = new MutableProjectSourceOverlay();
    if (inline == null) overlay.write(filePath, html);
    overlay.write(script, inline ?? readFileSync(script, 'utf8').replace('message =', 'value ='));
    super(overlay);
  }

  override readFile(file: string): string | undefined {
    const text = super.readFile(file);
    if (text != null && file.replaceAll('\\', '/').endsWith('/template-compiler/package.json')) {
      const manifest = JSON.parse(text);
      if (manifest.name === '@aurelia/template-compiler') return JSON.stringify({ ...manifest, version: this.version });
    }
    return text;
  }
}

test.each([
  ['2.0.0-rc.0', false],
  ['2.0.0-rc.1', false],
  ['2.0.0-rc.2', true],
] as const)('template-compiler %s owns let target, scope, diagnostics and member type', async (version, preserve) => {
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new CompilerInstall(version));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation',
      ...(preserve ? { telemetry: { inquiryProfile: 'aot' as const }, includeCompilerOccurrencePrecedents: true } : {}),
    });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'app-root')!;
    const instructions = resource.compilation.compiledTemplate.instructions.filter(row => row instanceof LetBindingInstruction);
    const effects = resource.runtimeAnalysis.runtimeRendering.scopeEffects.filter(row => row instanceof LetBindingScopeEffect);
    const targets = preserve
      ? ['order_id', 'plainName', 'extra_namePart', '_literal_part', 'full_name']
      : ['orderId', 'plainName', 'extraNamePart', 'literalPart', 'fullName'];
    expect(instructions.map(row => row.target)).toEqual(targets);
    expect(effects.map(row => row.target)).toEqual(targets);
    expect(effects.at(-1)?.targetContext).toBe('binding-context');

    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.AppDiagnostics, sourceFile: { filePath }, page: { size: 50 },
    }).value as SemanticAppDiagnosticsResult;
    expect(diagnostics.rows.map(row => html.slice(row.source?.start, row.source?.end)))
      .toEqual(preserve ? ['orderId', 'fullName'] : ['order_id', 'full_name']);
    const name = targets[0]!;
    const offset = html.indexOf(name + '}') + 2;
    const prefix = html.slice(0, offset).split('\n');
    const info = app.ask({
      kind: SemanticAppQueryKind.TemplateCursorInfo,
      cursor: { filePath, offset, line: prefix.length - 1, character: prefix.at(-1)!.length },
    }).value as SemanticTemplateCursorInfoResult;
    // This host intentionally hides implementation files. Preserve the
    // selected compiler's interpretation, not a proven declaration jump.
    expect(info.selectedMember).toBeNull();
    expect(info.uncertainty?.category).toBe('let-target-unverified');
    expect(info.displayText).toContain(`selected <let> rule uses '${name}'`);
    const stable = html.indexOf('plainName}') + 2;
    const stablePrefix = html.slice(0, stable).split('\n');
    const control = app.ask({
      kind: SemanticAppQueryKind.TemplateCursorInfo,
      cursor: { filePath, offset: stable, line: stablePrefix.length - 1, character: stablePrefix.at(-1)!.length },
    }).value as SemanticTemplateCursorInfoResult;
    expect(control.selectedMember).toMatchObject({
      name: 'plainName', scopeRole: 'let-local', typeDisplay: 'string', source: { start: html.indexOf('plain-name') },
    });

    const rows = app.emission.framework.observations.filter(row => row.rule === 'let-underscores');
    expect(rows.map(row => row.value)).toEqual(targets);
    expect(rows.map(row => html.slice(row.start, row.end)))
      .toEqual(['order_id', 'plain-name', 'EXTRA_NAME--part', '_literal_part', 'full_name']);
    expect(rows.every(row => row.state === 'known' && row.filePath === filePath)).toBe(true);
    // The metadata-only compiler supplies a selected static reading, but
    // only bindings whose two actual spellings differ are unsafe for edits.
    expect(rows.map(row => row.unverifiedTarget)).toEqual([true, undefined, true, true, true]);

    // The existing RC.2 detached build contract must agree with the ordinary authoring compiler.
    if (preserve) {
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [filePath] });
      const wire = batch.resources[0]!.value!.definitions[0]!.rows.flatMap(row => row.flatMap(({ value }) =>
        value.type === TemplateCompilerFrameworkInstructionType.HydrateLetElement ? value.instructions : []));
      expect(wire.map(binding => binding.type === TemplateCompilerFrameworkInstructionType.LetBinding && binding.to))
        .toEqual(targets);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});

test('unsupported compiler keeps decoded evidence open; invalid commands are not let bindings', async () => {
  const source = [
    "import { customElement } from 'aurelia';",
    String.raw`@customElement({ name: 'app-root', template: '<let order\u005fid.bind="value"></let><let skipped_name.trigger="noop()"></let>' })`,
    "export class App { value = 'Hello'; noop() {} }",
  ].join('\n');
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new CompilerInstall('1.0.0', source));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = app.emission.framework.observations.filter(row => row.rule === 'let-underscores');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'unknown', value: 'unknown', filePath: script });
    expect(source.slice(rows[0]!.start, rows[0]!.end)).toBe(String.raw`order\u005fid`);
    expect(rows[0]?.message).toContain('Cannot verify');
    expect(rows[0]).not.toHaveProperty('unverifiedTarget');
    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.AppDiagnostics, sourceFile: { filePath: script }, page: { size: 50 },
    }).value as SemanticAppDiagnosticsResult;
    expect(diagnostics.rows.map(row => [source.slice(row.source?.start, row.source?.end), row.frameworkErrorCode]))
      .toEqual([['trigger', 'AUR0704']]);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});
