import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  collectRetainedCompilerRegistrationPressure,
  materializeSemanticAppStandardConfigurationSourceAttachments,
  materializeSemanticAppTemplateCompilerHandoffs,
  semanticAppNeedsRuntimeCompositionAnalysis,
} from '../src/template/browser-template.js';
import * as requirements from '../src/template/runtime-registration-requirements.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const view = path.join(root, 'src/my-app.html');
const before = '<main>One: ${message}</main>';
const after = '<main>Two: ${message}</main>';
const options = {
  analysisDepth: 'runtime-topology',
  includeAuthoringTemplates: false,
  includeCompilerOccurrencePrecedents: true,
  telemetry: { inquiryProfile: 'aot' },
} as const;

async function build() {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(view, before);
  const host = new NodeSemanticRuntimeProjectInputHost(overlay);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  runtime.frameworkSupport.selectBuildCompilerTarget('rc2');
  return { runtime, overlay, host };
}

test('a held app checks its convention HTML even without an import, event or subsequent openApp', async () => {
  const { runtime, overlay } = await build();
  try {
    const app = await runtime.openApp(options);
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(batch.resources[0]?.address?.sourceAttachment?.templateSource?.oldText).toBe(before);

    // Another consumer can observe inputs in this generation that the app never used.
    const unrelated = path.join(root, 'not-a-compiler-input.txt');
    expect(app.project.inputGeneration.host.readFile(unrelated)).toBeUndefined();
    overlay.write(unrelated, 'new');
    expect(app.project.inputGeneration.validate().isCurrent).toBe(false);
    expect(app.isCurrent()).toBe(true);
    app.requireCurrent();

    overlay.write(view, after);
    expect(app.isCurrent()).toBe(false);
    expect(() => materializeSemanticAppTemplateCompilerHandoffs({ app })).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    const changed = await runtime.openApp(options);
    const next = materializeSemanticAppTemplateCompilerHandoffs({ app: changed });
    expect(next.resources[0]?.address?.sourceAttachment?.templateSource?.oldText).toBe(after);
    expect(batch.resources[0]?.address?.sourceAttachment?.templateSource?.oldText).toBe(before);
    overlay.write(view, before);
    expect(changed.isCurrent()).toBe(false);
    const restored = await runtime.openApp(options);
    expect(materializeSemanticAppTemplateCompilerHandoffs({ app: restored })
      .resources[0]?.address?.sourceAttachment?.templateSource?.oldText).toBe(before);
    expect(app.isCurrent()).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a convention edit during projection vetoes publication without a watcher notification', async () => {
  const { runtime, overlay } = await build();
  const project = requirements.projectSemanticAppRuntimeRegistrationRequirements;
  const projection = vi.spyOn(requirements, 'projectSemanticAppRuntimeRegistrationRequirements');
  try {
    const app = await runtime.openApp(options);
    projection.mockImplementationOnce((...args) => {
      const result = project(...args);
      overlay.write(view, after);
      return result;
    });
    expect(() => materializeSemanticAppTemplateCompilerHandoffs({ app })).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    expect(projection).toHaveBeenCalledTimes(1);
    expect(app.isCurrent()).toBe(false);
  } finally { projection.mockRestore(); runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('build projections share a single ingress proof and validate after an external selector', async () => {
  const { runtime, overlay, host } = await build();
  try {
    const app = await runtime.openApp(options);
    const read = vi.spyOn(host, 'readFile');
    const templateReads = () => read.mock.calls.filter(([file]) => path.resolve(file) === view).length;
    semanticAppNeedsRuntimeCompositionAnalysis(app);
    expect(templateReads()).toBe(1);
    read.mockClear();
    materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(templateReads()).toBe(2);
    read.mockClear();
    materializeSemanticAppStandardConfigurationSourceAttachments(app);
    expect(templateReads()).toBe(2);

    const selector = new Set<string>();
    const has = vi.spyOn(selector, 'has').mockImplementation(() => {
      overlay.write(view, after);
      return false;
    });
    expect(() => collectRetainedCompilerRegistrationPressure(app, selector))
      .toThrow(SemanticRuntimeAnalysisCurrentnessError);
    expect(has).toHaveBeenCalled();
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
