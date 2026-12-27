import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

function routedTemplates() {
  const app = routerReviewApp();
  app.save('app.ts', "import report from './report.html';\n" + declarations.replace("template:'Report'", "template:report"));
  app.save('report.html', '<p>${missing}</p>');
  return { ...app, file: path.join(app.root, 'report.html') };
}

const ownership = {
  kind: 'template-document-ownership', analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: false, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
} as const;

test('source-only ownership cannot issue a declaration; a later inventory compiles the complete catalog', async () => {
  const { root, file, save, dispose } = routedTemplates();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  const inventory = { ...ownership, kind: 'resource-inventory', projectKey, includeTypeSurfaces: false } as const;
  try {
    await runtime.answerAppQuery({ ...ownership, projectKey });
    const sources = authority.ownership()!;
    expect(sources.emission.mountedCompilationForFile(runtime.workspace.store, file)).toBeNull();
    const result = await runtime.answerAppQuery(inventory);
    expect(sources.isAdmitted()).toBe(false);
    expect(authority.current()).toBeNull();
    const compiler = authority.ownership()!;
    expect(compiler.emission.mountedCatalog!.compilations).toHaveLength(4);
    expect(compiler.emission.mountedCompilationForFile(runtime.workspace.store, file)?.definition.name).toBe('report-route');
    const ordinary = await runtime.answerAppQuery({ ...inventory, inquiryProfile: 'mcp-orientation' });
    expect(result.value).toEqual(ordinary.value);
    expect(result.coverage).toBe(ordinary.coverage);
    save('report.html', '<template as-custom-element="local-card">Hi</template><local-card></local-card>');
    await runtime.answerAppQuery(inventory);
    expect(authority.ownership()!.emission.mountedCompilationForFile(runtime.workspace.store, file)).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('retained editor inventory can issue exact compiler subjects, never shared markup', async () => {
  const { root, file, save, dispose } = routedTemplates();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const inventory = { ...ownership, kind: 'resource-inventory', projectKey, includeTypeSurfaces: false } as const;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  try {
    await runtime.answerAppQuery(inventory);
    const first = authority.ownership()!;
    const subject = first.emission.mountedCompilationForFile(runtime.workspace.store, file);
    expect(subject?.definition.name).toBe('report-route');
    expect(first.emission.mountedCompilationForFile(runtime.workspace.store, path.join(root, 'app.html'))?.definition.name)
      .toBe('router-app');
    save('app.ts', "import report from './report.html';\n" + declarations
      .replace("template:'Archive'", 'template:report').replace("template:'Report'", 'template:report'));
    await runtime.answerAppQuery(inventory);
    expect(first.isAdmitted()).toBe(false);
    expect(authority.ownership()!.emission.mountedCompilationForFile(runtime.workspace.store, file)).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
