import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Page, Response } from 'playwright';
import type { build } from 'vite';

type BuildResult = Awaited<ReturnType<typeof build>>;

interface OutputFile {
  readonly fileName: string;
  readonly kind: 'entry' | 'chunk' | 'asset' | 'map' | 'public';
  readonly byteLength: number;
  readonly sha256: string;
}

export interface WrittenBuild {
  readonly sha256: string;
  readonly files: readonly OutputFile[];
}

export interface PageDelivery {
  readonly build: string;
  /** Responses actually read by the scenario page. No synthetic asset requests. */
  readonly fetched: readonly { fileName: string; resourceType: string; sha256: string }[];
  /** Positive V8 execution ranges on the exact script, not every module within it. */
  readonly executed: readonly string[];
  /** Separate HTTP reads, not evidence that the application requested a source map. */
  readonly checkedMaps: readonly string[];
}

const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function outputFiles(result: BuildResult) {
  return (Array.isArray(result) ? result : [result]).flatMap(value => {
    if (!('output' in value)) throw new Error('Expected completed Vite output, not a watcher');
    return value.output;
  });
}

async function* contents(root: string, prefix = ''): AsyncGenerator<[string, Buffer]> {
  for (const name of await readdir(join(root, prefix))) {
    const fileName = prefix + name;
    const file = join(root, fileName);
    const info = await lstat(file);
    if (info.isDirectory()) yield* contents(root, fileName + '/');
    else {
      assert(info.isFile(), 'Not a regular build file: ' + fileName);
      yield [fileName, await readFile(file)];
    }
  }
}

/** Recheck the whole output, including files the browser never requested. */
export async function assertWrittenBuild(outDir: string, expected: WrittenBuild): Promise<void> {
  const pending = new Map(expected.files.map(file => [file.fileName, file.sha256]));
  for await (const [fileName, bytes] of contents(outDir)) {
    assert(pending.has(fileName), 'Unaccounted build file: ' + fileName);
    assert.equal(sha(bytes), pending.get(fileName), 'Written bytes differ: ' + fileName);
    pending.delete(fileName);
  }
  assert.equal(pending.size, 0, 'Missing build files: ' + [...pending.keys()].join(', '));
}

/** Call only after a successful write:true build, outside all plugin hooks.
 * The assurance harness uses a clean directory and external source maps. */
export async function verifyBuildOutput(result: BuildResult, outDir: string, publicDir?: string): Promise<WrittenBuild> {
  const files = new Map<string, OutputFile>();
  const add = (fileName: string, kind: OutputFile['kind'], bytes: string | Uint8Array) => {
    assert(!files.has(fileName), 'Conflicting output paths: ' + fileName);
    files.set(fileName, Object.freeze({ fileName, kind, byteLength: Buffer.byteLength(bytes), sha256: sha(bytes) }));
  };
  const outputs = outputFiles(result);
  for (const item of outputs) {
    if (item.type === 'chunk') add(item.fileName, item.isEntry ? 'entry' : 'chunk', item.code);
    else add(item.fileName, item.fileName.endsWith('.map') ? 'map' : 'asset', item.source);
  }
  for (const item of outputs) {
    if (item.type !== 'chunk') continue;
    const map = item.map;
    assert(map, 'Expected source map for ' + item.fileName);
    const name = item.fileName + '.map';
    assert.equal(files.get(name)?.sha256, sha(map.toString()), 'Detached source map: ' + name);
    assert.equal(map.file, basename(item.fileName), 'Wrong source map target: ' + name);
    assert(item.code.trimEnd().endsWith('//# sourceMappingURL=' + basename(name)), 'Wrong map link: ' + item.fileName);
  }
  // Vite copies public/ independently of the bundler. Never accept arbitrary
  // extra files merely because they happen to be present in dist/.
  if (publicDir) {
    for await (const [name, bytes] of contents(publicDir)) add(name, 'public', bytes);
  }
  const ordered = [...files.values()].sort((a, b) => a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0);
  const manifest = Object.freeze({ sha256: sha(JSON.stringify(ordered)), files: Object.freeze(ordered) });
  await assertWrittenBuild(outDir, manifest);
  return manifest;
}

export async function verifyPageDelivery<T>(
  page: Page,
  origin: string,
  manifest: WrittenBuild,
  journey: () => Promise<T>,
): Promise<{ result: T; delivery: PageDelivery }> {
  const files = new Map(manifest.files.map(file => [file.fileName, file]));
  function lookup(url: string) {
    const target = new URL(url);
    assert.equal(target.origin, new URL(origin).origin, 'Response from another origin: ' + url);
    const name = target.pathname === '/' ? 'index.html' : decodeURIComponent(target.pathname.slice(1));
    const file = files.get(name);
    assert(file, 'Unexpected response: ' + url);
    return file;
  }
  const pending: Promise<void>[] = [];
  const errors: unknown[] = [];
  const fetched: PageDelivery['fetched'][number][] = [];
  const capture = async (response: Response) => {
    if (response.status() === 204 && response.url() === new URL('/favicon.ico', origin).href) return;
    const file = lookup(response.url());
    assert.equal(response.status(), 200, response.url());
    const sha256 = sha(await response.body());
    assert.equal(sha256, file.sha256, 'Fetched bytes differ: ' + file.fileName);
    fetched.push({ fileName: file.fileName, resourceType: response.request().resourceType(), sha256 });
  };
  const onResponse = (response: Response) => pending.push(capture(response).catch(error => { errors.push(error); }));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  page.on('response', onResponse);
  const { result, scripts } = await (async () => {
    try {
      const result = await journey();
      return { result, scripts: await page.coverage.stopJSCoverage() };
    } finally {
      page.off('response', onResponse);
      await Promise.all(pending);
    }
  })();
  if (errors.length) throw errors[0];
  assert(fetched.some(f => f.fileName === 'index.html' && f.resourceType === 'document'), 'No entry document fetched');
  const executed = new Set<string>();
  for (const script of scripts) {
    if (!script.url.startsWith('http') || !script.functions.some(fn => fn.ranges.some(r => r.count > 0))) continue;
    const file = lookup(script.url);
    if (file.kind !== 'entry' && file.kind !== 'chunk') continue;
    assert(fetched.some(f => f.fileName === file.fileName && f.resourceType === 'script'), 'No script response: ' + script.url);
    assert(script.source != null && sha(script.source) === file.sha256, 'Executed bytes differ: ' + file.fileName);
    executed.add(file.fileName);
  }
  assert([...executed].some(name => files.get(name)?.kind === 'entry'), 'No emitted entry executed');
  const checkedMaps: string[] = [];
  for (const { fileName, kind, sha256 } of manifest.files) {
    if (kind !== 'map') continue;
    const url = new URL('/' + fileName.split('/').map(encodeURIComponent).join('/'), origin);
    const response = await page.request.get(url.href, { maxRedirects: 0 });
    assert.equal(response.status(), 200, url.href);
    assert.equal(sha(await response.body()), sha256, 'Served source map differs: ' + fileName);
    checkedMaps.push(fileName);
    await response.dispose();
  }
  return { result, delivery: { build: manifest.sha256, fetched, executed: [...executed], checkedMaps } };
}
