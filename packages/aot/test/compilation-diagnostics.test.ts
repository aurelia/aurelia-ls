import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const options = {
  mode: 'production', environmentName: 'client', sourcemap: true, runtimeConfiguration: 'require-replaceable',
} as const;
const temporary: string[] = [];

async function application(html: string, panels: readonly string[] = [], panelTemplate = '<section><au-slot></au-slot></section>') {
  const root = await mkdtemp(path.join(tmpdir(), 'aot-diagnostics-'));
  temporary.push(root);
  const view = path.join(root, 'view.html');
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowArbitraryExtensions: true },
    include: ['*.ts', '*.html'],
  }));
  await writeFile(path.join(root, 'main.ts'), [
    "import { Aurelia, customElement, StandardConfiguration } from '@aurelia/runtime-html';",
    "import template from './view.html';",
    ...panels.map((fields, i) =>
      `@customElement({ name: 'pc-panel-${i}', template: '${panelTemplate}', ${fields} }) class Panel${i} {}`),
    `@customElement({ name: 'pc-app', template, dependencies: [${panels.map((_, i) => `Panel${i}`).join(',')}] })`,
    "class App { message = 'bound'; }",
    'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
  ].join('\n'));
  await writeFile(view, html);
  return {
    view,
    build: (compilationMode: 'compatible' | 'strict' = 'strict') =>
      new SemanticAotArtifactProvider().openBuild({ ...options, root, compilationMode }),
  };
}

afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('causal build diagnostics', () => {
  it('locates the exact asset input read by a source hook, not an earlier equal URL', async () => {
    const attribute = 'src="./leaf.svg?x=1&amp;y=2"';
    const line = '<pc-panel-0><img alt="🌱" ';
    const html = `<img ${attribute}>\r\n${line}${attribute}></pc-panel-0>`;
    const { view } = await application(html, [
      "processContent: node => { node.setAttribute('data-seen', node.firstElementChild.getAttribute('src')); }",
    ]);
    const start = html.lastIndexOf(attribute);
    await expect(new SemanticAotArtifactProvider().openBuild({
      ...options, root: path.dirname(view),
      resolveTemplateAssets: (_file, tag, attributes) => tag === 'img' && attributes.has('src')
        ? [{ name: 'src', parts: [{ specifier: './leaf.svg?url' }] }] : [],
    })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: view, id: view, start, end: start + attribute.length,
      loc: { file: view, line: 2, column: line.length },
      message: expect.stringContaining(`${view}:2:${line.length}: <img> src was observed by processContent`),
    });
  });

  it('distinguishes a reached parser failure from a registration refusal and reopens after repair', async () => {
    const html = '<p>First</p>\r\n<input value.bind="message +">';
    const { view, build } = await application(html);
    await expect(build('compatible')).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: view,
      message: expect.stringMatching(/AUR0155.*Unexpected token EOF/u),
      start: html.indexOf('message'), end: html.indexOf('">'),
      loc: { file: view, line: 2, column: 19 },
    });
    await writeFile(view, html.replace('message +', 'message'));
    const session = await build();
    expect(session.templateDispositionFor({ sourcePath: view })).toBe('compiled');
    expect(session.advisories).toEqual([]);
  });

  it.each([
    ['before<table>inside ${message}<tr><td>x</td></tr>after</table>', 'inside ${message}', /several authored text carriers/],
    ['<template class="ok" containerless><p>Home</p></template>', 'containerless', /containerless.*root <template>/],
  ] as const)('reports unsupported compilation rather than inventing invalid syntax: %s', async (html, site, reason) => {
    const { view, build } = await application(html);
    const start = html.indexOf(site);
    await expect(build()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: view, start, end: start + site.length,
      message: expect.stringMatching(reason),
    });
  });

  it('distinguishes a forbidden root surrogate from an unsupported root control', async () => {
    const { view, build } = await application('<template id="root"><p>Home</p></template>');
    await expect(build()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: view, start: 10, end: 19,
      message: expect.stringMatching(/AUR0702.*invalid 'id'/u),
    });
  });

  it('names the unsupported hook at its declaration in both modes and spells out whole-app preservation', async () => {
    const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/compatible-hooks');
    const file = path.join(root, 'src/dynamic-gate.ts');
    const start = (await readFile(file, 'utf8')).indexOf('processContent');
    const provider = new SemanticAotArtifactProvider();
    await expect(provider.openBuild({ ...options, root })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: file, start, end: start + 'processContent'.length,
      message: expect.stringMatching(/getBoundingClientRect.*compatible.*entire application as JIT/u),
    });
    const session = await provider.openBuild({ ...options, root, compilationMode: 'compatible' });
    expect(session.advisories).toMatchObject([{
      code: 'AOT_APPLICATION_JIT_FALLBACK', loc: { file, line: 8, column: 9 },
      sourcePath: path.join(root, 'src/runtime-page.html'),
      message: expect.stringMatching(/No AOT.*compiler and expression parser.*getBoundingClientRect/u),
    }]);
  });

  it('gives a usable whole-app alternative to an unconfined hook in hybrid mode', async () => {
    const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/compatible-hooks');
    const provider = new SemanticAotArtifactProvider();
    const profile = { ...options, root, runtimeConfiguration: 'preserve' } as const;
    await expect(provider.openBuild({
      ...profile, compilationMode: 'hybrid', runtimeTemplates: ['src/runtime-page.html'],
    })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
      message: expect.stringMatching(/getBoundingClientRect.*remove runtimeTemplates.*compilationMode: "compatible".*entire application as JIT/u),
    });
    const runtime = await provider.openBuild({ ...profile, compilationMode: 'compatible' });
    expect(runtime.evidence().compilation.fallbackScope).toBe('application');
    expect(runtime.evidence().artifacts).toHaveLength(0);
  });

  it('does not recommend a mode-only switch when the requested guarantees conflict with JIT', async () => {
    const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/compatible-hooks');
    const provider = new SemanticAotArtifactProvider();
    await expect(provider.openBuild({ ...options, root, resolveTemplateAssets: () => [] })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
      message: expect.stringMatching(/getBoundingClientRect.*RC\.2.*templateAssets/u),
    });
    await expect(provider.openBuild({
      ...options, root,
      frameworkLinks: {
        protocol: 1, policy: 'require-applied', mapPosture: 'performance-no-map', modules: [], graphFingerprint: 'fixture',
      },
    })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
      message: expect.stringMatching(/getBoundingClientRect.*frameworkLinks.*require-applied/u),
    });
  });

  it('does not mask a malformed inline expression behind an unrelated JIT fallback trigger', async () => {
    const { view, build } = await application(
      '<pc-panel-0></pc-panel-0>', ['processContent: node => { node.getBoundingClientRect(); }'],
      '<input value.bind="message +">',
    );
    const file = path.join(path.dirname(view), 'main.ts');
    const start = (await readFile(file, 'utf8')).indexOf('message +');
    for (const mode of ['strict', 'compatible'] as const) {
      await expect(build(mode)).rejects.toMatchObject({
        code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: file, start, end: start + 'message +'.length,
        message: expect.not.stringContaining('compilationMode: "compatible"'),
      });
    }
  });

  it.each([
    ['containerless: true', ''],
    ['containerless: false', ' containerless'],
    ['containerless: false', ' containerless if.bind="message"'],
  ])('compiles host bindings but removes uncompiled children with the host: %s%s', async (fields, usage) => {
    const child = '<span au-slot="value" data-label="Status">${unread}</span>';
    const html = `<pc-panel-0${usage} title.bind="message">${child}</pc-panel-0>`;
    const { view, build } = await application(html, [
      `${fields}, bindables: ["title", "label"], processContent: node => {
        node.setAttribute("label", node.firstElementChild.getAttribute("data-label"));
        return false;
      }`,
    ]);
    const session = await build();
    const { payload } = await session.artifactFor({ sourcePath: view });
    const patch = await session.virtualModuleFor({ specifier: payload!.payloadSpecifier });
    expect(session.evidence().compilation.fallbackScope).toBe('none');
    expect(patch?.code).toContain('pc-panel-0');
    expect(patch?.code).toContain('"to": "title"');
    expect(patch?.code).toContain('"to": "label"');
    expect(patch?.code).toContain('Status');
    expect(patch?.code).not.toContain('"span"');
    expect(patch?.code).not.toContain('unread');
  });

  it('keeps empty, formatting-only, consumed, projected and ordinary opaque child cases compiled', async () => {
    const { view, build } = await application([
      '<pc-panel-0></pc-panel-0>',
      '<pc-panel-0> \n <!-- note --> </pc-panel-0>',
      '<pc-panel-1>consumed</pc-panel-1>',
      '<pc-panel-2><span>${message}</span></pc-panel-2>',
      '<pc-panel-3><span>opaque ${message}</span></pc-panel-3>',
    ].join(''), [
      'containerless: true, processContent: () => false',
      'containerless: true, processContent: node => { node.textContent = ""; return false; }',
      'containerless: true, processContent: () => true',
      'containerless: false, processContent: () => false',
    ]);
    const session = await build();
    expect(session.templateDispositionFor({ sourcePath: view })).toBe('compiled');
    expect(session.advisories).toEqual([]);
  });
});
