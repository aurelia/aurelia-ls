import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

import { frameworkSelectionIsOpen } from '../src/api/framework-report.js';
import { frameworkBuild, frameworkBuildReview, frameworkDeclarationInspector } from '../src/framework/build-identity.js';
import { frameworkInstallation } from '../src/framework/installation.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { frameworkRules, frameworkTargetRule, selectFramework } from '../src/framework/release-rules.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, frameworkRevision, isFullPreview, SEMANTIC_FRAMEWORK_TARGETS, type SemanticFrameworkPackage } from '../src/framework/versions.js';
import { ProjectModuleResolutionKind } from '../src/project-analysis/project-module-resolution.js';
import { routerRegistration } from '../src/router/router-package.js';

const root = path.resolve(import.meta.dirname, 'sample');
const compiler = '@aurelia/template-compiler';
const kernel = '@aurelia/kernel';
const entry = 'dist/esm/index.mjs';
const zero = '2.0.0-rc.0';
const one = '2.0.0-rc.1';
const two = '2.0.0-rc.2';
const { releases } = JSON.parse(readFileSync(new URL('../../../scripts/release-census.json', import.meta.url), 'utf8')) as {
  releases: Record<string, { revision: string; packages: Record<string, { files: Record<string, string> }> }>;
};

const freeze = JSON.parse(readFileSync(new URL('../../../scripts/framework-freeze.json', import.meta.url), 'utf8')) as {
  label: string; rev: string;
  packages: Record<string, { files: Record<string, string>; manifest: object }>;
};
const candidate = JSON.parse(readFileSync(new URL('../../../scripts/framework-candidate.json', import.meta.url), 'utf8')) as typeof freeze;
const builds: Record<string, Pick<(typeof releases)[string], 'packages'>> = {
  ...releases, [freeze.label]: freeze, [candidate.label]: candidate,
};

function probe(name: string, advertised: string, actual: string, file = entry) {
  const manifest = path.join(root, 'physical', name, 'package.json');
  const locator = path.join(root, 'linked', name);
  const runtimeFile = path.join(locator, file);
  const digest = Buffer.from(builds[actual]!.packages[name]!.files[file]!, 'hex').toString('base64url');
  return frameworkBuild({ name, locator, runtimeFile, manifest }, advertised, {
    readFileContentDigest: candidate => {
      expect(candidate).toBe(runtimeFile);
      return digest;
    },
  });
}

test('published profiles and revisions agree with the entire registry census', () => {
  const published = SEMANTIC_FRAMEWORK_TARGETS.filter(id => /^\d/.test(id));
  expect([...published].sort()).toEqual(Object.keys(releases).sort());
  for (const target of published) expect(frameworkRevision(target)).toBe(releases[target]!.revision);
});

test('the offline catalog matches each release only within the selected package and conditional entry', () => {
  for (const [version, { packages }] of Object.entries(releases)) {
    for (const [name, { files }] of Object.entries(packages)) {
      for (const [file, hash] of Object.entries(files)) {
        if (!file.endsWith('js')) continue;
        const expected = Object.keys(builds).filter(other => builds[other]!.packages[name]?.files[file] === hash);
        expect(probe(name, version, version, file)).toMatchObject({ state: 'matched', matches: expected });
      }
    }
  }
  expect(probe(compiler, '2.0.0-local', one)).toMatchObject({ state: 'unavailable', matches: [zero, one] });
  expect(probe('aurelia', two, one)?.matches).toEqual([one, two, FREEZE_PROFILE, CANDIDATE_PROFILE]);
  expect(probe(compiler, one, zero)?.matches).toEqual([zero, one]);
  expect(probe(compiler, one, zero, 'dist/esm/index.dev.mjs')).toMatchObject({ state: 'conflict', matches: [zero] });
  expect(probe(compiler, two, one)).toMatchObject({ state: 'conflict', matches: [zero, one] });
});

test('the preview ledger covers conditional entries and never selects a profile by matching one file', () => {
  expect(freeze.label).toBe(FREEZE_PROFILE);
  expect(freeze.rev).toBe(frameworkRevision(FREEZE_PROFILE));
  let shared = 0;
  for (const [name, { files }] of Object.entries(freeze.packages)) {
    for (const [file, hash] of Object.entries(files)) {
      if (!file.endsWith('js')) continue;
      const same = releases[two]!.packages[name]?.files[file] === hash;
      if (same && file === entry) ++shared;
      expect(probe(name, two, FREEZE_PROFILE, file)).toMatchObject({
        state: same ? 'matched' : 'conflict',
        matches: Object.keys(builds).filter(other => builds[other]!.packages[name]?.files[file] === hash),
      });
    }
  }
  expect(shared).toBe(9);
  const pkg = (name: string) => ({
    ...edge(name, 'app'), version: two, build: probe(name, two, FREEZE_PROFILE),
  });
  const selected = pkg(compiler);
  const review = selectFramework('installed', [pkg('aurelia'), selected, { ...selected, importer: 'other' }]);
  expect(review.profile).toBe('installed');
  const installed = frameworkInstallation(review);
  expect(installed).toMatchObject({ conflicts: 2, sharedEntries: 2 });
  expect(installed.freezeEntries).toBeUndefined();
  expect(installed.candidateEntries).toBeUndefined();
  expect(review.rules.find(rule => rule.id === 'let-underscores')!.state).toBe('unknown');
});

test('preserve both explicit identities across a same-label change to four packages', () => {
  expect(SEMANTIC_FRAMEWORK_TARGETS.filter(isFullPreview)).toEqual([FREEZE_PROFILE, CANDIDATE_PROFILE]);
  expect(candidate.rev).toBe('5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48');
  expect(candidate.label).toBe(CANDIDATE_PROFILE);
  expect(frameworkRevision(CANDIDATE_PROFILE)).toBe(candidate.rev);
  const owners = ['@aurelia/fetch-client', '@aurelia/router', '@aurelia/runtime', '@aurelia/runtime-html'];
  expect(Object.keys(candidate.packages).sort()).toEqual(Object.keys(freeze.packages).sort());
  for (const [name, { files }] of Object.entries(candidate.packages)) {
    for (const [file, hash] of Object.entries(files)) {
      if (!file.endsWith('js')) continue;
      const matches = probe(name, two, CANDIDATE_PROFILE, file)?.matches;
      expect(matches, name + '/' + file).toEqual(Object.keys(builds).filter(other => builds[other]!.packages[name]?.files[file] === hash));
      expect(matches?.includes(FREEZE_PROFILE)).toBe(!owners.includes(name));
    }
  }
  const selected = (name: string, version: string) => ({
    ...edge(name, 'app'), version: two, build: probe(name, two, version),
  });
  const mixed = selectFramework('installed', [selected(compiler, FREEZE_PROFILE),
    selected(owners[0]!, FREEZE_PROFILE), selected(owners[2]!, CANDIDATE_PROFILE)]);
  expect(mixed.profile).toBe('installed');
  expect(frameworkInstallation(mixed)).toMatchObject({ conflicts: 3, sharedEntries: 1, freezeEntries: 1, candidateEntries: 1 });
});

test('compare exception endpoints directly, including two restorations rather than a monotone version ordering', () => {
  const profiles = [zero, one, two, FREEZE_PROFILE, CANDIDATE_PROFILE] as const;
  for (const rule of ['computed-setter-lookup', 'fetch-retry-replacement-budget', 'portal-callback-context',
    'hydration-child-view', 'stop-from-started', 'router.cancel-subscriber'] as const) {
    const restored = rule === 'stop-from-started' || rule === 'router.cancel-subscriber';
    expect(profiles.map(profile => frameworkTargetRule(profile, rule)), rule)
      .toEqual([restored || rule === 'computed-setter-lookup', restored, restored, false, true]);
  }
  expect(profiles.map(profile => frameworkTargetRule(profile, 'router.navigation-recovery'))).toEqual([false, false, false, true, true]);
});

test('active preview comparisons check the selected pin, even when both previews share the compiler', () => {
  const name = '@aurelia/runtime-html';
  const owner = path.join(root, 'physical', name);
  const inspect = (profile: typeof CANDIDATE_PROFILE | typeof FREEZE_PROFILE, actual: typeof candidate) => {
    const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost());
    const inputs = authority.capture({ projectKey: 'app', rootDir: root }).createReadScope('variants');
    const files = actual.packages[name]!.files;
    vi.spyOn(inputs, 'readFileContentDigest').mockImplementation(file => {
      const digest = files[path.relative(owner, file).split(path.sep).join('/')];
      return digest && Buffer.from(digest, 'hex').toString('base64url');
    });
    vi.spyOn(inputs.host, 'readFile').mockReturnValue(JSON.stringify(actual.packages[name]!.manifest));
    const row = { ...edge(name, 'app'), version: two, manifest: path.join(owner, 'package.json'),
      runtimeFile: path.join(owner, entry), build: probe(name, two, actual.label) };
    const review = frameworkBuildReview(inputs);
    const selection = selectFramework(profile, [row]);
    expect(review(selection, false).packages[0]).not.toHaveProperty('candidateDifferences');
    return frameworkInstallation(review(selection));
  };
  expect(inspect(CANDIDATE_PROFILE, candidate)).not.toHaveProperty('differentFromCandidate');
  expect(inspect(FREEZE_PROFILE, freeze)).not.toHaveProperty('differentFromFreeze');
  expect(inspect(CANDIDATE_PROFILE, freeze)).toMatchObject({ freezeEntries: 1, differentFromCandidate: [name] });
  expect(inspect(FREEZE_PROFILE, candidate)).toMatchObject({ candidateEntries: 1, differentFromFreeze: [name] });
});

test('check the owning declaration leaves independently of the identical facade or compiler barrel', () => {
  const pkg: SemanticFrameworkPackage = {
    ...edge(compiler, 'app'), kind: 'type', version: two, build: undefined, runtimeFile: null,
  };
  const entry = 'dist/types/index.d.ts';
  const leaf = 'dist/types/interfaces-template-compiler.d.ts';
  const pinned = releases[two]!.packages[compiler]!.files;
  const preview = freeze.packages[compiler]!.files;
  expect(pinned[entry]).toBe(preview[entry]);
  expect(pinned[leaf]).not.toBe(preview[leaf]);
  function inspect(files: Record<string, string>, target = false) {
    const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost());
    const inputs = authority.capture({ projectKey: 'app', rootDir: root }).createReadScope('types');
    vi.spyOn(inputs, 'readFileContentDigest').mockImplementation(candidate => {
      const file = path.relative(path.dirname(pkg.manifest!), candidate).split(path.sep).join('/');
      return Buffer.from(files[file]!, 'hex').toString('base64url');
    });
    const selected = frameworkDeclarationInspector(inputs)(pkg);
    if (!target) return selected;
    const review = frameworkBuildReview(inputs);
    const selection = selectFramework(FREEZE_PROFILE, [selected]);
    expect(review(selection, false).packages[0]?.freezeDifferences).toBeUndefined();
    return review(selection).packages[0]!;
  }
  expect(inspect(pinned).declarationIssues).toBeUndefined();
  expect(inspect(preview, true).freezeDifferences).toBeUndefined();
  const partialRollback = inspect({ ...preview, [leaf]: pinned[leaf]! }, true);
  expect(partialRollback.declarationIssues).not.toContain(leaf);
  expect(partialRollback.freezeDifferences).toEqual([leaf]);
  expect(frameworkInstallation({ packages: [partialRollback] }).differentFromFreeze).toEqual([compiler]);
  const changed = inspect({ ...pinned, [leaf]: preview[leaf]! });
  expect(changed.declarationIssues).toEqual([leaf]);
  const active = selectFramework('installed', [changed, { ...changed, importer: 'other' }]);
  expect(frameworkInstallation(active)).toMatchObject({ versions: [], conflicts: 0, declarationIssues: 1 });
  expect(frameworkSelectionIsOpen({ ...active, rules: [] })).toBe(true);
});

test('missing, unindexed and locally changed implementations are not identified as releases', () => {
  const manifest = path.join(root, 'package.json');
  const edge = { name: compiler, manifest, locator: root, runtimeFile: path.join(root, entry) };
  const host = { readFileContentDigest: () => { throw new Error('Unselected file read'); } };
  expect(frameworkBuild({ ...edge, runtimeFile: null }, two, host)?.state).toBe('unavailable');
  const custom = { ...edge, runtimeFile: path.join(root, 'custom.js') };
  expect(frameworkBuild(custom, two, { readFileContentDigest: () => 'patched' })?.state).toBe('unrecognized');
  const digest = Buffer.from(releases[one]!.packages[compiler]!.files[entry]!, 'hex').toString('base64url');
  expect(frameworkBuild(custom, two, { readFileContentDigest: () => digest }))
    .toMatchObject({ state: 'conflict', matches: [zero, one] });
  expect(frameworkBuild({ ...edge, name: '@aurelia/other' }, two, host)).toBeUndefined();
  expect(frameworkBuild(edge, two, { readFileContentDigest: () => undefined })?.state).toBe('unavailable');
  expect(frameworkBuild(edge, two, { readFileContentDigest: () => 'patched' }))
    .toMatchObject({ state: 'unrecognized', matches: [] });
});

function edge(name: string, importer: string, actual = one): SemanticFrameworkPackage {
  return {
    importer, specifier: name, name, version: one, requested: one, status: 'resolved',
    manifest: path.join(root, name, 'package.json'), resolvedFile: null, runtimeFile: path.join(root, name, entry),
    linked: false, mode: 'import', kind: 'dependency', role: 'compiler', build: probe(name, one, actual),
  };
}

test('a missing declaration-only import leaves even an explicit reading open without inventing a runtime', () => {
  const missing: SemanticFrameworkPackage = {
    ...edge(compiler, 'library.ts'), name: null, version: null, kind: 'type', status: 'missing',
    manifest: null, runtimeFile: null, build: undefined,
  };
  const reading = selectFramework('master-af62886741', [missing]);
  expect(frameworkSelectionIsOpen(reading)).toBe(true);
  expect(frameworkInstallation(reading)).toMatchObject({
    versions: [], unresolved: 0, unresolvedTypes: 1, unverified: 0, conflicts: 0,
  });
  expect(reading.summary).toContain('Unresolved type-only references: 1');
  expect(frameworkSelectionIsOpen(selectFramework('master-af62886741', []))).toBe(false);
});

test('the selected compiler and its own kernel must agree with the advertised build', () => {
  const current = edge(compiler, 'runtime-html');
  const rule = (...packages: SemanticFrameworkPackage[]) =>
    frameworkRules('installed', packages).find(row => row.id === 'let-underscores')!.state;
  expect(rule(current)).toBe('disabled');
  expect(rule(current, edge(kernel, 'another-importer', two))).toBe('disabled');
  expect(rule(current, edge(kernel, current.runtimeFile!, two))).toBe('unknown');
  expect(rule(edge(compiler, 'runtime-html', two))).toBe('unknown');
});

test('a rule can describe the selected compiler without authorizing edits under a divergent runtime', () => {
  const clean = edge(compiler, 'runtime-html');
  const drift = { ...clean, build: { ...clean.build!, variantIssues: ['dist/esm/index.dev.mjs'] } };
  const redirected = { ...clean, viteRemap: 'serve' } as const;
  const helper = edge(kernel, clean.runtimeFile!);
  const letRule = (...packages: SemanticFrameworkPackage[]) =>
    frameworkRules('installed', packages).find(row => row.id === 'let-underscores')!;
  expect(letRule(clean, helper)).not.toHaveProperty('unverifiedTarget');
  expect(letRule(clean, { ...helper, name: null, status: 'missing', build: undefined }).state).toBe('unknown');
  expect(letRule(clean, { ...helper, name: 'unrelated', status: 'mismatch', build: undefined }).state).toBe('unknown');
  expect(letRule(drift, helper)).toMatchObject({ state: 'disabled', unverifiedTarget: true });
  expect(letRule(clean, { ...helper, build: drift.build })).toMatchObject({ state: 'disabled', unverifiedTarget: true });
  expect(letRule({ ...clean, build: { ...clean.build!, state: 'unavailable' } }).unverifiedTarget).toBe(true);
  expect(letRule(redirected)).toMatchObject({ state: 'unknown', explanation: expect.stringContaining('Vite') });
  expect(letRule(clean, { ...helper, viteRemap: 'both' }).state).toBe('unknown');
  expect(letRule(clean, { ...helper, importer: 'unrelated', viteRemap: 'build' }).state).toBe('disabled');
  expect(frameworkInstallation({ packages: [redirected] }).remapped).toEqual([compiler]);
  expect(frameworkRules(two, [redirected]).find(row => row.id === 'let-underscores')!.state).toBe('enabled');
});

test('a historical profile can explain a different spelling without authorizing the corresponding edits', () => {
  const selected = edge(compiler, 'runtime-html');
  const helper = edge(kernel, selected.runtimeFile!);
  const read = (...packages: SemanticFrameworkPackage[]) => frameworkRules('master-af62886741', packages)
    .find(row => row.id === 'let-underscores')!;
  expect(read(selected, helper)).toMatchObject({ state: 'enabled', basis: 'explicit', unverifiedTarget: true });
  const installed = { ...selected, version: two, build: probe(compiler, two, two) };
  expect(read(installed, helper)).not.toHaveProperty('unverifiedTarget');
  const overlay = frameworkRules('redesign-2595', [selected, helper], undefined, 'master-af62886741');
  expect(overlay.find(row => row.id === 'let-underscores')).toMatchObject({ state: 'enabled', unverifiedTarget: true });
});

test.each([FREEZE_PROFILE, CANDIDATE_PROFILE])('%s edits require the corresponding runtime as well as a shared compiler', profile => {
  const pkg = (name: string, importer: string): SemanticFrameworkPackage => ({
    ...edge(name, importer), version: two, build: { ...probe(name, two, profile)!, variantFiles: ['dev.js'] },
  });
  const selected = pkg(compiler, 'app');
  const helper = pkg(kernel, selected.runtimeFile!);
  const allow = (...packages: SemanticFrameworkPackage[]) =>
    !frameworkRules(profile, packages).find(row => row.id === 'let-underscores')!.unverifiedTarget;
  expect(allow(selected, helper)).toBe(true);
  const renderer = pkg('@aurelia/runtime-html', 'app');
  const other = profile === FREEZE_PROFILE ? CANDIDATE_PROFILE : FREEZE_PROFILE;
  expect(selected.build?.matches).toEqual([FREEZE_PROFILE, CANDIDATE_PROFILE]);
  expect(allow(selected, helper, renderer)).toBe(true);
  const switched = { ...probe(renderer.name!, two, other)!, variantFiles: ['dev.js'] };
  expect(allow(selected, helper, { ...renderer, build: switched })).toBe(false);
  expect(allow(selected, helper, { ...renderer, build: { ...renderer.build!, variantIssues: ['dev.js'] } })).toBe(false);
  expect(allow(selected, edge(kernel, helper.importer))).toBe(false);
  expect(allow(selected, { ...helper, importer: 'somewhere else' })).toBe(false);
  expect(allow(selected, { ...helper, build: { ...helper.build!, variantIssues: ['dev.js'] } })).toBe(false);
  expect(allow(selected, helper, { ...pkg('aurelia', 'app'), viteAliasRisk: 'serve' })).toBe(false);
  const facade = pkg('aurelia', 'app');
  expect(allow(selected, helper, facade)).toBe(true);
  expect(allow(selected, helper, { ...facade, build: { ...facade.build!, variantFiles: undefined } })).toBe(false);
  expect(allow(selected, helper, { ...facade, build: { ...facade.build!, variantIssues: ['dev.js'] } })).toBe(false);
  expect(allow(selected, helper, { ...edge(compiler, 'sibling'), role: 'other' })).toBe(true);
  expect(allow()).toBe(false);
});

test('a review notes conditional drift without replacing active rules or claiming the other entry ran', () => {
  const selected = edge(compiler, 'app');
  const current = selectFramework('installed', [selected, { ...selected, importer: 'sibling' }]);
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost());
  const scope = authority.capture({ projectKey: 'app', rootDir: root }).createReadScope('variants');
  const inspected = frameworkBuildReview(scope)(current);
  expect(current.packages[0]?.build?.variantIssues).toBeUndefined();
  expect(inspected.packages[0]?.build?.state).toBe('matched');
  expect(inspected.packages[0]?.build?.variantFiles).toEqual([
    'dist/cjs/index.cjs', 'dist/cjs/index.dev.cjs', 'dist/esm/index.dev.mjs',
  ]);
  expect(inspected.packages[0]?.build?.variantIssues).toEqual([
    'package.json', 'dist/cjs/index.cjs', 'dist/cjs/index.dev.cjs', 'dist/esm/index.dev.mjs',
  ]);
  expect(inspected.packages[0]?.build?.reason).toContain('different from ' + one + ': package.json');
  const frozen = { ...selected, version: two, build: probe(compiler, two, FREEZE_PROFILE) };
  const reviewed = frameworkBuildReview(scope)(selectFramework(FREEZE_PROFILE, [frozen]));
  expect(reviewed.packages[0]?.build?.reason).toContain('different from ' + FREEZE_PROFILE + ': package.json');
  expect(inspected.rules).toBe(current.rules);
  expect(frameworkInstallation(inspected)).toMatchObject({ variantIssues: 4, sharedEntries: 1, conflicts: 0 });
  expect(frameworkSelectionIsOpen({ ...inspected, rules: [] })).toBe(true);
});

test('an extra export condition cannot hide behind unchanged published entry files', () => {
  const selected = edge(compiler, 'app');
  const current = selectFramework('installed', [selected]);
  const { manifest } = JSON.parse(readFileSync(new URL('../../../scripts/release-census.json', import.meta.url), 'utf8'))
    .releases[one].packages[compiler];
  function inspect(browser: boolean) {
    class Metadata extends NodeSemanticRuntimeProjectInputHost {
      override readFile(file: string): string | undefined {
        if (path.normalize(file) !== selected.manifest) return undefined;
        const exports = manifest.exports;
        return JSON.stringify(browser
          ? { ...manifest, exports: { ...exports, '.': { browser: './other.mjs', ...exports['.'] } } }
          : { ...manifest, description: 'A different description' }, null, 2);
      }
    }
    const authority = new SemanticRuntimeProjectInputAuthority(new Metadata());
    const inputs = authority.capture({ projectKey: 'app', rootDir: root }).createReadScope('variants');
    const result = frameworkBuildReview(inputs)(current);
    return result.packages[0]?.build?.variantIssues;
  }
  expect(inspect(false)).not.toContain('package.json');
  expect(inspect(true)).toContain('package.json');
});

test('a replaced registered router is not vouched for by a matching copy at another importer', () => {
  const html = edge('@aurelia/runtime-html', 'app');
  const router = { ...edge('@aurelia/router', 'app', two), role: 'router', kind: 'value' } as const;
  const recognizer = { ...edge('@aurelia/route-recognizer', router.runtimeFile!), role: 'router' } as const;
  const peer = { ...html, importer: router.runtimeFile!, role: 'router' } as const;
  const another = { ...router, importer: 'another', build: probe('@aurelia/router', one, one) };
  const edges: SemanticFrameworkPackage[] = [html, another, router, peer, recognizer];
  const check = (owner: typeof router) => routerRegistration({
    ...owner, logicalRuntimeFile: owner.runtimeFile, locator: root, importerManifest: null, instance: null, opening: null,
    resolution: ProjectModuleResolutionKind.TypeScript,
  }, edges, 'installed');
  expect(check(router)).toMatchObject({ activeProfile: null, registrationProblem: expect.stringContaining('verify') });
  expect(check(another)).toMatchObject({ activeProfile: one, registrationProblem: null });
  edges.push({ ...another, importer: 'redirected', viteRemap: 'build' });
  expect(check({ ...another, importer: 'redirected' })).toMatchObject({
    activeProfile: null, registrationProblem: expect.stringContaining('Vite'),
  });
  expect(check(another)).toMatchObject({ activeProfile: one, registrationProblem: null });
});
