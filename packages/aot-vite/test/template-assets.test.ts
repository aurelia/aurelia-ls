import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkCompilerPackages } from '../src/compiler-target.js';
import { createTemplateAssetResolver } from '../src/template-assets.js';
import type { AureliaAotOptions } from '../src/contracts.js';

const root = mkdtempSync(join(tmpdir(), 'aot-template-'));
const file = join(root, 'index.html');
const url = './the%20image.svg?v=42#shape';
const specifier = join(root, 'the image.svg').replaceAll('\\', '/') + '?url&v=42&no-inline';
writeFileSync(join(root, 'the image.svg'), '<svg/>');
const warn = vi.fn();
const preview: AureliaAotOptions = {
  compilerTarget: 'post-rc2-preview',
  provider: { openBuild: vi.fn() },
};
afterAll(() => rmSync(root, { force: true, recursive: true }));

describe('the official template asset boundary', () => {
  it('distinguishes preview defaults from the RC.2 loader and explicit opt-out', () => {
    expect(createTemplateAssetResolver({ provider: preview.provider }, warn)).toBeUndefined();
    expect(createTemplateAssetResolver({ ...preview, conventions: { templateAssets: false } }, warn)).toBeUndefined();
    const resolve = createTemplateAssetResolver(preview, warn)!;
    expect(resolve(file, 'img', new Map([['src', url]]))).toEqual([{ name: 'src', parts: [{ specifier }, '#shape'] }]);
    expect(resolve(file, 'img', new Map([['src', url], ['au-vite-ignore', '']]))).toEqual([
      { name: 'au-vite-ignore', parts: null },
    ]);
    const mixed = 'data:image/gif;base64,QQ== 2x, ' + url + ' 1x, https://example.org 3x';
    expect(resolve(file, 'source', new Map([['srcset', mixed]]))).toEqual([{
      name: 'srcset', parts: ['data:image/gif;base64,QQ== 2x, ', { specifier }, '#shape', ' 1x, https://example.org 3x'],
    }]);
    for (const literal of ['${dynamic}', '/public.png', '//other/path', 'data:image/png,123', '#anchor', '%wrong', '']) {
      expect(resolve(file, 'img', new Map([['src', literal]]))).toEqual([]);
    }
    expect(resolve(file, 'img', new Map([['src.bind', 'value']]))).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not widen the official metadata allowlist', () => {
    const resolve = createTemplateAssetResolver(preview, warn)!;
    const meta = (property: string) => resolve(file, 'meta', new Map([['property', property], ['content', url]]));
    for (const property of ['og:image:url', ' Og:Video:secure_url ', 'og:audio']) expect(meta(property)).toHaveLength(1);
    for (const property of ['og:video:url', 'og:audio:url', 'description']) expect(meta(property)).toHaveLength(0);
  });

  it('applies missing policy before Vite delimiter checks; deduplicates per template and recovers on a new build', () => {
    const warnings = vi.fn();
    const resolve = createTemplateAssetResolver(preview, warnings)!;
    const attrs = new Map([['src', 'missing%23one.svg']]);
    expect(resolve(file, 'img', attrs)).toEqual([]);
    expect(resolve(file, 'img', attrs)).toEqual([]);
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(resolve(join(root, 'other.html'), 'img', attrs)).toEqual([]);
    expect(warnings).toHaveBeenCalledTimes(2);
    writeFileSync(join(root, 'missing#one.svg'), 'exists');
    expect(() => createTemplateAssetResolver(preview, warn)!(file, 'img', attrs)).toThrow(/delimiter/);
    expect(() => resolve(file, 'img', new Map([['src', 'the%20image.svg?url&raw']]))).toThrow(/raw/);
    expect(() => createTemplateAssetResolver({ ...preview, conventions: { templateAssets: { onMissing: 'error' } } }, warn)!
      (file, 'img', new Map([['src', 'broken.png']]))).toThrow(/broken.png/);
  });
});

it('checks real resolved package instances, not dependency ranges or a project-wide guessed version', () => {
  function entry(location: string, version: string) {
    const pkg = join(root, location, 'node_modules/@aurelia/runtime-html');
    mkdirSync(join(pkg, 'dist/esm'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@aurelia/runtime-html', version }));
    return join(pkg, 'dist/esm/index.mjs');
  }
  const main = entry('app', '2.0.0-rc.2');
  const nested = entry('app/nested', '99.0.0');
  expect(() => checkCompilerPackages([main], undefined)).not.toThrow();
  expect(() => checkCompilerPackages([main, nested], undefined)).toThrow(/runtime-html@99.0.0/);
  // A single unsupported entry must fail even without a second copy to compare.
  const dotted = nested.replace('index.mjs', './index.mjs');
  expect(() => checkCompilerPackages([dotted], undefined)).toThrow(/runtime-html@99.0.0/);
  const upper = nested.replace('index.mjs', 'INDEX.mjs');
  if (process.platform === 'win32') {
    expect(() => checkCompilerPackages([upper], undefined)).toThrow(/runtime-html@99.0.0/);
  } else {
    expect(() => checkCompilerPackages([upper], undefined)).not.toThrow();
  }
  entry('app/nested', '2.0.0-rc.2');
  expect(() => checkCompilerPackages([main, nested], 'post-rc2-preview')).toThrow(/both/);
  expect(() => checkCompilerPackages([main], 'post-rc2-preview')).not.toThrow();
});
