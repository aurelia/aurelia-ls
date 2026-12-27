import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  createSemanticRuntime,
  NodeSemanticRuntimeProjectInputHost,
  resolveSemanticProjectFindingRulePolicy,
  SemanticAppQueryKind,
  SemanticProjectFindingRuleId,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputReadKind,
  SemanticSourceWorldCurrentnessKind,
  SemanticSourceWorldInputReceipt,
  resolveSemanticSourceWorld,
} from '../src/index.js';
import { bootWorkspaceFromSourceWorld } from '../src/boot/boot-workspace.js';

const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })));
});

describe('semantic source-world currentness', () => {
  test('an unresolved disagreement between workspace and project is not retried indefinitely or published', async () => {
    const rootDir = await createWorkspace();
    await writeWorkspaceFile(rootDir, 'views/cart.html', 'Cart');
    let workspace = false;
    const host = new NodeSemanticRuntimeProjectInputHost();
    const directory = host.directoryExists.bind(host);
    vi.spyOn(host, 'directoryExists').mockImplementation(name =>
      path.normalize(name) === path.join(rootDir, 'views') ? !workspace : directory(name));
    const authority = new SemanticRuntimeProjectInputAuthority(host);
    const scan = authority.captureWorkspace.bind(authority);
    const admit = authority.capture.bind(authority);
    const attempts = vi.spyOn(authority, 'captureWorkspace').mockImplementation(input => {
      workspace = true;
      return scan(input);
    });
    vi.spyOn(authority, 'capture').mockImplementation(input => {
      workspace = false;
      return admit(input);
    });
    expect(() => resolveSemanticSourceWorld({ rootDir, projectInputAuthority: authority }))
      .toThrow(/conflicting revisions.*directory-existence/);
    expect(attempts).toHaveBeenCalledTimes(2);
  });

  test('an arbitrary discovery failure is propagated without replay, even with similar wording', async () => {
    const rootDir = await createWorkspace();
    const host = new NodeSemanticRuntimeProjectInputHost();
    const error = new Error('Source-world receipt observed conflicting revisions');
    const read = vi.spyOn(host, 'readDirectory').mockImplementationOnce(() => { throw error; });
    expect(() => resolveSemanticSourceWorld({ rootDir, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host) }))
      .toThrow(error);
    expect(read).toHaveBeenCalledOnce();
  });

  test('an ordinal never takes the name of a discovered project, in either discovery order', async () => {
    const rootDir = await createWorkspace();
    const add = (folder: string, name: string) =>
      writeWorkspaceFile(rootDir, folder + '/package.json', JSON.stringify({ name }));
    const keys = (world: ReturnType<typeof resolveSemanticSourceWorld>) =>
      Object.fromEntries(world.projects.map(p => [path.basename(p.rootDir), p.projectKey]));
    await add('day', 'dispatch');
    await add('night', 'dispatch');
    const original = resolveSemanticSourceWorld({ rootDir });
    expect(keys(original)).toEqual({ day: 'dispatch', night: 'dispatch:2' });

    // Local project markers need not be publishable npm package names.
    // Reserve all explicit spellings before assigning any duplicate suffix.
    await add('arrival', 'dispatch:2');
    await add('west', 'dispatch:3');
    await add('south', 'dispatch');
    const changed = original.resolveCurrent();
    expect(changed.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(keys(changed.sourceWorld)).toEqual({
      arrival: 'dispatch:2', day: 'dispatch', night: 'dispatch:4', south: 'dispatch:5', west: 'dispatch:3',
    });
    expect(keys(resolveSemanticSourceWorld({ rootDir }))).toEqual(keys(changed.sourceWorld));
    for (const dir of ['arrival', 'south', 'west']) await rm(path.join(rootDir, dir), { recursive: true });
    const restored = changed.sourceWorld.resolveCurrent().sourceWorld;
    expect(keys(restored)).toEqual(keys(original));
    expect(restored.sourceWorldRevision).toBe(original.sourceWorldRevision);
  });

  test('re-resolves marker ownership on project creation and deletion', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/root.ts', 'export const root = true;\n');
    const authority = new SemanticRuntimeProjectInputAuthority(undefined, {
      authorityForRead: () => ({ mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }),
    });
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projectInputAuthority: authority,
    });
    expect(baseline.projects).toHaveLength(1);

    const nestedRoot = path.join(workspaceRoot, 'packages', 'feature');
    const markerFile = await writeWorkspaceFile(nestedRoot, 'package.json', '{"name":"feature"}');
    await writeWorkspaceFile(nestedRoot, 'src/feature.ts', 'export const feature = true;\n');
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        markerFile,
      ),
    ]);

    const created = baseline.resolveCurrent();
    expect(created.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(created.sourceWorld.projects.map((project) => project.rootDir)).toContain(path.normalize(nestedRoot));
    expect(projectForRoot(created.sourceWorld, nestedRoot).sourceFiles.map((source) => source.path))
      .toContain('src/feature.ts');

    await rm(nestedRoot, { force: true, recursive: true });
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        markerFile,
      ),
    ]);
    const removed = created.sourceWorld.resolveCurrent();
    expect(removed.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(removed.sourceWorld.projects).toHaveLength(1);
    expect(removed.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
  });

  test('distinguishes irrelevant directory churn, source membership, and source text changes', async () => {
    const workspaceRoot = await createWorkspace();
    const sourceFile = await writeWorkspaceFile(
      workspaceRoot,
      'src/main.ts',
      'export const value = 1;\n',
    );
    const authority = new SemanticRuntimeProjectInputAuthority();
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [{ rootDir: workspaceRoot }],
      projectInputAuthority: authority,
    });
    const boot = bootWorkspaceFromSourceWorld(baseline, 'source-world-equivalent-store');

    await writeWorkspaceFile(workspaceRoot, 'README.md', '# Irrelevant to source membership\n');
    const irrelevant = baseline.resolveCurrent();
    expect(irrelevant.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(irrelevant.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
    const rebound = boot.forEquivalentSourceWorld(irrelevant.sourceWorld);
    expect(rebound.store).toBe(boot.store);
    expect(rebound.projects[0]?.inputGeneration).not.toBe(boot.projects[0]?.inputGeneration);

    const addedSource = await writeWorkspaceFile(
      workspaceRoot,
      'src/added.ts',
      'export const added = true;\n',
    );
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        addedSource,
      ),
    ]);
    const admitted = irrelevant.sourceWorld.resolveCurrent();
    expect(admitted.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(admitted.sourceWorld.projects[0]?.sourceFiles.map((source) => source.path))
      .toContain('src/added.ts');

    await rm(addedSource);
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        addedSource,
      ),
    ]);
    const removed = admitted.sourceWorld.resolveCurrent();
    expect(removed.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(removed.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);

    await writeFile(sourceFile, 'export const value = 2;\n');
    authority.advance([
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, sourceFile),
    ]);
    const contentOnly = removed.sourceWorld.resolveCurrent();
    expect(contentOnly.kind).toBe(SemanticSourceWorldCurrentnessKind.Current);
    expect(contentOnly.sourceWorld).toBe(removed.sourceWorld);
  });

  test('treats effective native exclusions as semantic and formatting-only edits as equivalent', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    await writeWorkspaceFile(workspaceRoot, 'golden/output.ts', 'export const generated = true;\n');
    const authority = new SemanticRuntimeProjectInputAuthority();
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [{ rootDir: workspaceRoot }],
      projectInputAuthority: authority,
    });
    expect(baseline.projects[0]?.sourceFiles.map((source) => source.path)).toContain('golden/output.ts');

    const configurationFile = await writeWorkspaceFile(
      workspaceRoot,
      'aurelia.project.json',
      '{"version":1,"authoredSources":{"excludedRoots":["golden"]}}',
    );
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        configurationFile,
      ),
    ]);
    const excluded = baseline.resolveCurrent();
    expect(excluded.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(excluded.sourceWorld.projects[0]?.effectiveExcludedSourceRootDirs)
      .toContain(path.join(workspaceRoot, 'golden'));
    expect(excluded.sourceWorld.projects[0]?.sourceFiles.map((source) => source.path))
      .not.toContain('golden/output.ts');

    await writeFile(configurationFile, `{
      // Equivalent policy, expressed as JSONC.
      "version": 1,
      "authoredSources": { "excludedRoots": ["golden",], },
    }`);
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        configurationFile,
      ),
    ]);
    const reformatted = excluded.sourceWorld.resolveCurrent();
    expect(reformatted.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(reformatted.sourceWorld.sourceWorldRevision).toBe(excluded.sourceWorld.sourceWorldRevision);
  });

  test('treats an explicit project gaining an empty native configuration as an equivalent plan', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    const authority = new SemanticRuntimeProjectInputAuthority();
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [{
        rootDir: workspaceRoot,
        sourceFiles: [{ path: 'src/main.ts' }],
      }],
      projectInputAuthority: authority,
    });
    const boot = bootWorkspaceFromSourceWorld(baseline, 'source-world-empty-config-rebind');
    const absentConfiguration = baseline.projects[0]!.projectConfiguration;
    expect(absentConfiguration.applicationState).toBe('absent');

    const configurationFile = await writeWorkspaceFile(
      workspaceRoot,
      'aurelia.project.json',
      '{"version":1}',
    );
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        configurationFile,
      ),
    ]);
    const configured = baseline.resolveCurrent();
    const appliedConfiguration = configured.sourceWorld.projects[0]!.projectConfiguration;

    expect(configured.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(configured.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
    expect(appliedConfiguration.revision).not.toBe(absentConfiguration.revision);
    expect(appliedConfiguration).toMatchObject({
      exists: true,
      acceptedVersion: 1,
      applicationState: 'applied',
      excludedSourceRootDirs: [],
    });
    const rebound = boot.forEquivalentSourceWorld(configured.sourceWorld);
    expect(rebound.store).toBe(boot.store);
    expect(rebound.projects[0]?.projectConfiguration).toBe(appliedConfiguration);
  });

  test('rebinds finding policy and exact provenance without changing source-world topology', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    const configurationFile = await writeWorkspaceFile(
      workspaceRoot,
      'aurelia.project.json',
      '{"version":1,"findings":{"aurelia.analysis.dynamic-registration-spread":"warning"}}',
    );
    const authority = new SemanticRuntimeProjectInputAuthority();
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [{ rootDir: workspaceRoot }],
      projectInputAuthority: authority,
    });
    const boot = bootWorkspaceFromSourceWorld(baseline, 'source-world-finding-policy-rebind');
    const baselineConfiguration = baseline.projects[0]!.projectConfiguration;
    const baselinePolicy = resolveSemanticProjectFindingRulePolicy(
      baselineConfiguration.findingPolicy,
      SemanticProjectFindingRuleId.DynamicRegistrationSpread,
    );

    await writeFile(configurationFile, `{
      "version": 1,
      "findings": {
        "aurelia.analysis.dynamic-registration-spread": "warning"
      }
    }`);
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        configurationFile,
      ),
    ]);
    const reformatted = baseline.resolveCurrent();
    const reformattedConfiguration = reformatted.sourceWorld.projects[0]!.projectConfiguration;
    const reformattedPolicy = resolveSemanticProjectFindingRulePolicy(
      reformattedConfiguration.findingPolicy,
      SemanticProjectFindingRuleId.DynamicRegistrationSpread,
    );

    expect(reformatted.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(reformatted.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
    expect(reformattedConfiguration.revision).not.toBe(baselineConfiguration.revision);
    expect(reformattedPolicy).toMatchObject({ disposition: 'warning', authority: 'project-configuration' });
    expect(reformattedPolicy.source?.start).not.toBe(baselinePolicy.source?.start);
    const rebound = boot.forEquivalentSourceWorld(reformatted.sourceWorld);
    expect(rebound.store).toBe(boot.store);
    expect(rebound.projects[0]?.projectConfiguration).toBe(reformattedConfiguration);

    await writeFile(configurationFile, '{"version":1,"findings":{"aurelia.analysis.dynamic-registration-spread":"off"}}');
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        configurationFile,
      ),
    ]);
    const policyChanged = reformatted.sourceWorld.resolveCurrent();
    const changedConfiguration = policyChanged.sourceWorld.projects[0]!.projectConfiguration;

    expect(policyChanged.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(policyChanged.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
    expect(resolveSemanticProjectFindingRulePolicy(
      changedConfiguration.findingPolicy,
      SemanticProjectFindingRuleId.DynamicRegistrationSpread,
    )).toMatchObject({ disposition: 'off', authority: 'project-configuration' });
    const policyRebound = rebound.forEquivalentSourceWorld(policyChanged.sourceWorld);
    expect(policyRebound.store).toBe(boot.store);
    expect(policyRebound.projects[0]?.projectConfiguration).toBe(changedConfiguration);
  });

  test('rebinds V2 profile changes and removal only on the configured project without replacing source topology', async () => {
    const workspaceRoot = await createWorkspace();
    const sibling = path.join(workspaceRoot, 'sibling');
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    await writeWorkspaceFile(sibling, 'src/peer.ts', 'export const peer = true;\n');
    const file = await writeWorkspaceFile(workspaceRoot, 'aurelia.project.json', '{"version":2}');
    const authority = new SemanticRuntimeProjectInputAuthority();
    let world = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [
        { rootDir: workspaceRoot, excludedSourceRoots: ['sibling'] },
        { rootDir: sibling },
      ],
      projectInputAuthority: authority,
    });
    let boot = bootWorkspaceFromSourceWorld(world, 'source-world-framework-profile-rebind');
    for (const profile of ['master-af62886741', 'redesign-2595', undefined]) {
      await writeFile(file, JSON.stringify({ version: 2, frameworkProfile: profile }));
      authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
      const current = world.resolveCurrent();
      expect(current.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
      const rebound = boot.forEquivalentSourceWorld(current.sourceWorld);
      expect(rebound.store).toBe(boot.store);
      expect(rebound.projects[0]!.projectConfiguration.frameworkProfile).toBe(profile ?? 'installed');
      expect(rebound.projects[0]!.projectConfiguration.revision).not.toBe(boot.projects[0]!.projectConfiguration.revision);
      expect(rebound.projects[1]!.projectConfiguration.frameworkProfile).toBe('installed');
      expect(rebound.projects[1]!.projectConfiguration.revision).toBe(boot.projects[1]!.projectConfiguration.revision);
      world = current.sourceWorld;
      boot = rebound;
    }
  });

  test('rebinds rejected configuration as applied when host exclusions keep topology unchanged', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    await writeWorkspaceFile(workspaceRoot, 'golden/output.ts', 'export const generated = true;\n');
    const configurationFile = await writeWorkspaceFile(
      workspaceRoot,
      'aurelia.project.json',
      '{"version":3,"authoredSources":{"excludedRoots":["golden"]}}',
    );
    const authority = new SemanticRuntimeProjectInputAuthority();
    const baseline = resolveSemanticSourceWorld({
      rootDir: workspaceRoot,
      projects: [{ rootDir: workspaceRoot, excludedSourceRoots: ['golden'] }],
      projectInputAuthority: authority,
    });
    const boot = bootWorkspaceFromSourceWorld(baseline, 'source-world-masked-config-rebind');
    const rejectedConfiguration = baseline.projects[0]!.projectConfiguration;
    expect(rejectedConfiguration).toMatchObject({
      acceptedVersion: null,
      applicationState: 'rejected',
      excludedSourceRootDirs: [],
    });

    await writeFile(
      configurationFile,
      '{"version":1,"authoredSources":{"excludedRoots":["golden"]}}',
    );
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        configurationFile,
      ),
    ]);
    const applied = baseline.resolveCurrent();
    const appliedConfiguration = applied.sourceWorld.projects[0]!.projectConfiguration;

    expect(applied.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(applied.sourceWorld.sourceWorldRevision).toBe(baseline.sourceWorldRevision);
    expect(appliedConfiguration.revision).not.toBe(rejectedConfiguration.revision);
    expect(appliedConfiguration).toMatchObject({
      acceptedVersion: 1,
      applicationState: 'applied',
      diagnostics: [],
    });
    expect(appliedConfiguration.excludedSourceRootDirs).toEqual([path.join(workspaceRoot, 'golden')]);
    const rebound = boot.forEquivalentSourceWorld(applied.sourceWorld);
    expect(rebound.store).toBe(boot.store);
    expect(rebound.projects[0]?.projectConfiguration).toBe(appliedConfiguration);
  });

  test('discovers authored files outside declared output directories and follows changed output configuration', async () => {
    const rootDir = await createWorkspace();
    await writeWorkspaceFile(rootDir, 'src/main.ts', 'export const ready = true;');
    await writeWorkspaceFile(rootDir, 'src/real.js', 'export const authored = true;');
    await writeWorkspaceFile(rootDir, 'ts-output/emit.js', '/* compiled */');
    await writeWorkspaceFile(rootDir, 'ts-output/named.ts', 'export const handAuthored = true;');
    await writeWorkspaceFile(rootDir, 'types-output/emit.d.ts', 'export declare const ready: boolean;');
    await writeWorkspaceFile(rootDir, 'web/output/bundle.js', '/* bundled */');
    const tsconfig = await writeWorkspaceFile(rootDir, 'tsconfig.json', JSON.stringify({
      files: ['src/main.ts', 'ts-output/named.ts'],
      compilerOptions: { outDir: './ts-output', declarationDir: './types-output', declaration: true },
    }));
    const vite = await writeWorkspaceFile(rootDir, 'vite.config.ts',
      "import { defineConfig as configure } from 'vite'; export default configure({root:'web',build:{outDir:'output'}});");
    const input = { rootDir, projects: [{ rootDir }] };
    const initial = resolveSemanticSourceWorld(input);
    const files = (world: typeof initial) => world.projects[0]!.sourceFiles.map(file => file.path);
    expect(files(initial)).toEqual(expect.arrayContaining(['src/real.js', 'ts-output/named.ts']));
    expect(files(initial)).not.toContain('web/output/bundle.js');
    expect(files(initial)).not.toContain('ts-output/emit.js');
    expect(files(initial)).not.toContain('types-output/emit.d.ts');

    // An authored host-supplied list still has its explicit meaning, including under an output root.
    expect(files(resolveSemanticSourceWorld({ rootDir, projects: [{ rootDir, sourceFiles: [{ path: 'web/output/bundle.js' }] }] })))
      .toEqual(['web/output/bundle.js']);
    await writeFile(vite, "export default { root: 'web', build: { outDir: 'output', ...unknownOptions } };");
    const changedVite = initial.resolveCurrent();
    expect(changedVite.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(files(changedVite.sourceWorld)).toContain('web/output/bundle.js');
    await writeFile(tsconfig, '{"compilerOptions":{"outDir":"elsewhere"}}');
    const changedTS = changedVite.sourceWorld.resolveCurrent();
    expect(changedTS.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(files(changedTS.sourceWorld)).toEqual(expect.arrayContaining(['ts-output/emit.js', 'types-output/emit.d.ts']));
  });

  test('preserves explicit files in declared outputs below a pruned ancestor without scanning it', async () => {
    const rootDir = await createWorkspace();
    const named = 'dist/site/owned.ts';
    const shared = 'dist/site/types/also-owned.ts';
    const neighbor = 'dist/site-old/other.ts';
    const excluded = 'dist/site/archive/ignored.ts';
    for (const file of [named, shared, neighbor, excluded, 'dist/site/bundle.js', 'dist/site/index.html']) {
      await writeWorkspaceFile(rootDir, file, '');
    }
    await writeWorkspaceFile(rootDir, 'tsconfig.json', JSON.stringify({
      files: [named, shared, shared, neighbor, excluded],
      compilerOptions: { outDir: 'dist/site/types' },
    }));
    await writeWorkspaceFile(rootDir, 'aurelia.project.json', JSON.stringify({
      version: 2, authoredSources: { excludedRoots: ['dist/site/archive'] },
    }));
    const config = await writeWorkspaceFile(rootDir, 'vite.config.ts', "export default { build: { outDir: 'dist/site' } };");
    const files = (world: ReturnType<typeof resolveSemanticSourceWorld>) =>
      world.projects[0]!.sourceFiles.map(file => file.path).filter(file => file.startsWith('dist/'));
    const initial = resolveSemanticSourceWorld({ rootDir, projects: [{ rootDir }] });
    expect(files(initial)).toEqual([named, shared]);
    expect(initial.receipt.reads.map(read => read.descriptor)).not.toContainEqual({
      kind: SemanticRuntimeProjectInputReadKind.DirectoryEntries, directoryName: path.join(rootDir, 'dist'),
    });
    expect(files(resolveSemanticSourceWorld({
      rootDir, projects: [{ rootDir, excludedSourceRoots: ['dist/site/types'] }],
    }))).toEqual([named]);
    expect(files(resolveSemanticSourceWorld({
      rootDir, projects: [{ rootDir, sourceDiscoveryOptions: { excludedDirectories: new Set(['dist']) } }],
    }))).toEqual([]);

    await writeFile(config, "export default { build: { outDir: 'dist/site-old' } };");
    const changed = initial.resolveCurrent();
    expect(changed.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(files(changed.sourceWorld)).toEqual([shared, neighbor]);
  });

  test('retains equivalent source membership when only compiler strictness changes', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    const tsconfigFile = await writeWorkspaceFile(
      workspaceRoot,
      'tsconfig.json',
      '{"compilerOptions":{"strict":false}}',
    );
    const authority = new SemanticRuntimeProjectInputAuthority(undefined, {
      authorityForRead: () => ({ mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }),
    });
    const runtime = await createSemanticRuntime({
      workspaceRoot,
      storeKey: 'source-world-tsconfig-currentness',
      projects: [{ rootDir: workspaceRoot }],
      projectInputAuthority: authority,
    });
    const sourceWorld = runtime.workspace.sourceWorld;
    const firstProject = runtime.workspace.projects[0]!;
    const firstAnswerBasis = (await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TypeScriptDiagnostics,
      projectKey: firstProject.projectKey,
    })).analysisBasis!;
    expect(firstProject.compilerOptions.options.strict).toBe(false);

    await writeFile(tsconfigFile, '{"compilerOptions":{"strict":true}}');
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        tsconfigFile,
      ),
    ]);

    const sourceAdmissionCurrentness = sourceWorld.resolveCurrent();
    expect(sourceAdmissionCurrentness.kind).toBe(SemanticSourceWorldCurrentnessKind.EquivalentPlan);
    expect(sourceAdmissionCurrentness.sourceWorld.sourceWorldRevision).toBe(sourceWorld.sourceWorldRevision);
    const nextGeneration = authority.capture(firstProject);
    const nextProject = firstProject.forInputGeneration(nextGeneration);
    const nextAnswerBasis = (await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TypeScriptDiagnostics,
      projectKey: firstProject.projectKey,
    })).analysisBasis!;
    expect(nextProject.inputGeneration).not.toBe(firstProject.inputGeneration);
    expect(nextProject.compilerOptions.options.strict).toBe(true);
    expect(nextAnswerBasis.revision).not.toBe(firstAnswerBasis.revision);
  });

  test('keeps revisions portable across store namespaces and pull/push currentness policy', async () => {
    const workspaceRoot = await createWorkspace();
    await writeWorkspaceFile(workspaceRoot, 'src/main.ts', 'export const main = true;\n');
    const pullAuthority = new SemanticRuntimeProjectInputAuthority();
    const pushAuthority = new SemanticRuntimeProjectInputAuthority(undefined, {
      authorityForRead: () => ({ mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }),
    });
    const options = {
      rootDir: workspaceRoot,
      projects: [{ rootDir: workspaceRoot }],
    } as const;
    const pulled = resolveSemanticSourceWorld({ ...options, projectInputAuthority: pullAuthority });
    const pushed = resolveSemanticSourceWorld({ ...options, projectInputAuthority: pushAuthority });
    expect(pushed.sourceWorldRevision).toBe(pulled.sourceWorldRevision);

    const firstBoot = bootWorkspaceFromSourceWorld(pulled, 'consumer-one');
    const secondBoot = bootWorkspaceFromSourceWorld(pushed, 'consumer-two');
    expect(firstBoot.workspaceKey).not.toBe(secondBoot.workspaceKey);
    expect(firstBoot.semanticWorkspaceKey).toBe(secondBoot.semanticWorkspaceKey);
    expect(firstBoot.semanticWorkspaceKey).toMatch(/^semantic-workspace:[A-Za-z0-9_-]{43}$/);
    expect(firstBoot.semanticWorkspaceKey).not.toBe(pulled.descriptorKey);
    expect(firstBoot.sourceWorld.sourceWorldRevision).toBe(secondBoot.sourceWorld.sourceWorldRevision);
    expect(() => firstBoot.forEquivalentSourceWorld(pushed)).toThrow(/another project-input authority/);

    const addedSource = await writeWorkspaceFile(
      workspaceRoot,
      'src/added.ts',
      'export const added = true;\n',
    );
    pushAuthority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.StructuralMembership,
        addedSource,
      ),
    ]);
    const pullChanged = pulled.resolveCurrent();
    const pushChanged = pushed.resolveCurrent();
    expect(pullChanged.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(pushChanged.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
    expect(pushChanged.sourceWorld.sourceWorldRevision).toBe(pullChanged.sourceWorld.sourceWorldRevision);
  });

  test('rejects a relevant event raised by a later exact-read validation callback', async () => {
    const workspaceRoot = await createWorkspace();
    const pushFile = await writeWorkspaceFile(workspaceRoot, 'a-push.ts', 'export const pushed = true;\n');
    const pullFile = await writeWorkspaceFile(workspaceRoot, 'z-pull.ts', 'export const pulled = true;\n');
    const authority = new SemanticRuntimeProjectInputAuthority(undefined, {
      authorityForRead: (descriptor) =>
        descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
          && path.normalize(descriptor.fileName).toLowerCase() === path.normalize(pushFile).toLowerCase()
          ? { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved }
          : null,
    });
    const pushRead = authority.captureExactFileContentRead(pushFile);
    const pullRead = authority.captureExactFileContentRead(pullFile);
    expect(pushRead.currentnessAuthority.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PushObserved);
    const receipt = new SemanticSourceWorldInputReceipt(authority, [pushRead, pullRead]);
    expect(receipt.reads.map((read) => read.readKey)).toEqual([pushRead.readKey, pullRead.readKey]);
    const validatePull = pullRead.validateObservedValue.bind(pullRead);
    vi.spyOn(pullRead, 'validateObservedValue').mockImplementation(() => {
      const validation = validatePull();
      authority.advance([
        new SemanticRuntimeProjectInputChange(
          SemanticRuntimeProjectInputChangeKind.FileValue,
          pushFile,
        ),
      ]);
      return validation;
    });

    expect(receipt.validate()).toMatchObject({
      isCurrent: false,
      changedReadKeys: [pushRead.readKey],
      changedFacets: [SemanticRuntimeProjectInputReadKind.FileContent],
    });
  });
});

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'aurelia-source-world-'));
  temporaryRoots.push(root);
  return root;
}

async function writeWorkspaceFile(rootDir: string, relativePath: string, text: string): Promise<string> {
  const fileName = path.join(rootDir, relativePath);
  await mkdir(path.dirname(fileName), { recursive: true });
  await writeFile(fileName, text);
  return fileName;
}

function projectForRoot(
  sourceWorld: ReturnType<typeof resolveSemanticSourceWorld>,
  rootDir: string,
) {
  const normalized = path.normalize(rootDir);
  const project = sourceWorld.projects.find((candidate) => path.normalize(candidate.rootDir) === normalized);
  if (project == null) {
    throw new Error(`Expected source-world project '${normalized}'.`);
  }
  return project;
}
