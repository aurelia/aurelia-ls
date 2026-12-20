import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, expect, test, vi } from 'vitest';

let fixture: string;
const execute = vi.fn();

// Keep the real CommonJS resolution and file hashing. Supply a local driver package
// and replace only the --version subprocess, so no browser binary is required.
vi.mock('node:module', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:module')>();
  return {
    ...original,
    createRequire: () => original.createRequire(path.join(fixture, 'probe.cjs')),
  };
});
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return {
    ...original,
    execFile: Object.assign(() => { throw new Error('Unexpected non-promisified launcher'); }, {
      [promisify.custom]: execute,
    }),
  };
});

const { resolveBenchmarkBrowserDriverIdentity } = await import('../src/browser.js');
const content = 'test driver binary';

async function driver(name = 'chromedriver'): Promise<string> {
  fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'aot-driver-')));
  const root = path.join(fixture, 'node_modules', 'chromedriver');
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name, version: '151.0.5' }));
  await writeFile(path.join(root, 'index.js'),
    "module.exports = { path: require('node:path').join(__dirname, 'driver'), version: '151.0.1.2' };");
  const file = path.join(root, 'driver');
  await writeFile(file, content);
  if (process.platform !== 'win32') await chmod(file, 0o755);
  return file;
}

function resolve(browserVersion = '151.0.8123.4') {
  return resolveBenchmarkBrowserDriverIdentity({ repositoryRoot: fixture, browserVersion });
}

afterEach(async () => {
  execute.mockReset();
  await rm(fixture, { recursive: true, force: true });
});

test('records package, driver version and the exact binary that answered --version', async () => {
  const file = await driver();
  execute.mockResolvedValue({ stdout: 'ChromeDriver 151.0.1.2 (build)\n' });
  await expect(resolve()).resolves.toEqual({
    name: 'chromedriver',
    version: '151.0.5/151.0.1.2',
    entry: {
      path: 'node_modules/chromedriver/driver',
      bytes: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
    },
  });
  expect(execute).toHaveBeenCalledWith(file, ['--version'], expect.objectContaining({ windowsHide: true }));
  await expect(resolve('152.0.1.2')).rejects.toThrow(/does not support recorded Chrome/u);
  await expect(resolve('unknown')).rejects.toThrow(/has no major component/u);
});

test.each(['ChromeDriver 151.0.0.9', 'ChromeDriver 151.0.1.2.9', 'not a version'])(
  'refuses a driver with mismatched output: %s',
  async (stdout) => {
    await driver();
    execute.mockResolvedValue({ stdout });
    await expect(resolve()).rejects.toThrow(/unexpected version/u);
  },
);

test('rejects the wrong manifest before probing the executable', async () => {
  await driver('not-chromedriver');
  await expect(resolve()).rejects.toThrow(/manifest .* invalid/u);
  expect(execute).not.toHaveBeenCalled();
});

test('a missing driver cannot fall back to a global installation', async () => {
  await rm(await driver());
  await expect(resolve()).rejects.toMatchObject({ code: 'ENOENT' });
  expect(execute).not.toHaveBeenCalled();
});
