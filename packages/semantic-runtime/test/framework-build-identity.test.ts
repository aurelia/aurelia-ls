import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { frameworkBuild } from '../src/framework/build-identity.js';
import { frameworkRules } from '../src/framework/release-rules.js';
import type { SemanticFrameworkPackage } from '../src/framework/versions.js';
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
  releases: Record<string, { packages: Record<string, { files: Record<string, string> }> }>;
};

function probe(name: string, advertised: string, actual: string, file = entry) {
  const manifest = path.join(root, 'physical', name, 'package.json');
  const locator = path.join(root, 'linked', name);
  const runtimeFile = path.join(locator, file);
  const digest = Buffer.from(releases[actual]!.packages[name]!.files[file]!, 'hex').toString('base64url');
  return frameworkBuild({ name, locator, runtimeFile, manifest }, advertised, {
    readFileContentDigest: candidate => {
      expect(candidate).toBe(runtimeFile);
      return digest;
    },
  });
}

test('the offline catalog matches each release only within the selected package and conditional entry', () => {
  for (const [version, { packages }] of Object.entries(releases)) {
    for (const [name, { files }] of Object.entries(packages)) {
      for (const [file, hash] of Object.entries(files)) {
        if (!file.endsWith('js')) continue;
        const expected = Object.keys(releases).filter(other => releases[other]!.packages[name]?.files[file] === hash);
        expect(probe(name, version, version, file)).toMatchObject({ state: 'matched', matches: expected });
      }
    }
  }
  expect(probe('aurelia', two, one)?.matches).toEqual([one, two]);
  expect(probe(compiler, one, zero)?.matches).toEqual([zero, one]);
  expect(probe(compiler, one, zero, 'dist/esm/index.dev.mjs')).toMatchObject({ state: 'conflict', matches: [zero] });
  expect(probe(compiler, two, one)).toMatchObject({ state: 'conflict', matches: [zero, one] });
});

test('missing, unindexed and locally changed implementations are not identified as releases', () => {
  const manifest = path.join(root, 'package.json');
  const edge = { name: compiler, manifest, locator: root, runtimeFile: path.join(root, entry) };
  const host = { readFileContentDigest: () => { throw new Error('Unselected file read'); } };
  expect(frameworkBuild({ ...edge, runtimeFile: null }, two, host)?.state).toBe('unavailable');
  expect(frameworkBuild({ ...edge, runtimeFile: path.join(root, 'custom.js') }, two, host)?.state).toBe('unavailable');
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

test('the selected compiler and its own kernel must agree with the advertised build', () => {
  const current = edge(compiler, 'runtime-html');
  const rule = (...packages: SemanticFrameworkPackage[]) =>
    frameworkRules('installed', packages).find(row => row.id === 'let-underscores')!.state;
  expect(rule(current)).toBe('disabled');
  expect(rule(current, edge(kernel, 'another-importer', two))).toBe('disabled');
  expect(rule(current, edge(kernel, current.runtimeFile!, two))).toBe('unknown');
  expect(rule(edge(compiler, 'runtime-html', two))).toBe('unknown');
});

test('a replaced registered router is not vouched for by a matching copy at another importer', () => {
  const html = edge('@aurelia/runtime-html', 'app');
  const router = { ...edge('@aurelia/router', 'app', two), role: 'router', kind: 'value' } as const;
  const recognizer = { ...edge('@aurelia/route-recognizer', router.runtimeFile!), role: 'router' } as const;
  const peer = { ...html, importer: router.runtimeFile!, role: 'router' } as const;
  const another = { ...router, importer: 'another', build: probe('@aurelia/router', one, one) };
  const edges = [html, another, router, peer, recognizer];
  const check = (owner: typeof router) => routerRegistration({
    ...owner, locator: root, importerManifest: null, instance: null, opening: null,
    resolution: ProjectModuleResolutionKind.TypeScript,
  }, edges, 'installed');
  expect(check(router)).toMatchObject({ activeProfile: null, registrationProblem: expect.stringContaining('verify') });
  expect(check(another)).toMatchObject({ activeProfile: one, registrationProblem: null });
});
