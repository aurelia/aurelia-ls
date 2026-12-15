import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Plugin } from 'vite';
import { expect, it } from 'vitest';
import { aureliaAot } from '../src/index.js';

it('distinguishes retained client instances from aliases, unused inputs and independent entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aot-instances-'));
  try {
    const body = 'export const token = Symbol("identity");';
    const make = async (owner: string) => {
      const pkg = join(root, owner);
      await mkdir(join(pkg, 'dist/esm'), { recursive: true });
      await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: '@aurelia/kernel', version: '2.0.0-rc.2' }));
      const file = join(pkg, 'dist/esm/index.mjs');
      await writeFile(file, body);
      return file.replaceAll('\\', '/');
    };
    const first = await make('one');
    const second = await make('two');
    const absolute = join(root, 'generated.mjs').replaceAll('\\', '/');
    const entry = join(root, 'main.js');
    const other = join(root, 'other.js');
    await writeFile(join(root, 'view.html'), '<p/>');
    const base = 'import view from "./view.html?aurelia-aot"; import {token} from "first"; export {view,token};';
    await writeFile(entry, base + 'import {token as peer} from "second"; export const same = token === peer;');
    await writeFile(other, 'export {token} from "second";');
    let target = first;
    let receipts = 0;
    const aliases: Plugin = {
      name: 'instance-control',
      resolveId(source) {
        if (source === 'first') return first;
        if (source === 'second') return { id: target, moduleSideEffects: false };
      },
      load(id) {
        if (id === '\0copy' || id === absolute) return body;
        if (id === absolute + '?unrelated') return 'export const token = Symbol("other");';
        if (id === '\0forward') return 'export {token} from "first";';
      },
    };
    const plugins = [aliases, ...aureliaAot({
      provider: { async openBuild() {
        return { async artifactFor({ sourcePath }) {
          return { sourcePath, code: 'export default "compiled";', digest: 'view', map: null };
        } };
      } },
      receipt: { onReceipt() { receipts++; } },
    })];
    const compile = (inputs = [entry]) => build({
      root, plugins, configFile: false, logLevel: 'silent',
      build: { write: false, rolldownOptions: { input: inputs, preserveEntrySignatures: 'strict' } },
    });

    await compile(); // two specifiers, one module
    target = '\0forward';
    await compile(); // even a separate forwarding module is not a second implementation
    target = absolute + '?unrelated';
    await compile(); // same export names under an absolute plugin ID, different implementation
    const spellings = [first.replace('/index.mjs', '/./index.mjs')];
    if (process.platform === 'win32') {
      spellings.push(first.replace('/index.mjs', '/INDEX.mjs'), first.replace('/dist/', '/DIST/'));
    }
    for (target of [second, first + '?peer', first + '#peer', '\0copy', absolute, ...spellings]) {
      await expect(compile()).rejects.toThrow(/one @aurelia\/kernel instance/u);
    }
    expect(receipts).toBe(3);
    target = second;
    await writeFile(entry, base + 'export const later = () => import("second");');
    await expect(compile()).rejects.toThrow(/one @aurelia\/kernel instance/u);
    await writeFile(entry, base + 'import "second";');
    await compile(); // visited but eliminated
    await writeFile(entry, base);
    await compile([entry, other]); // two distinct output roots, neither reaches the other
    target = first + '?raw';
    await writeFile(entry, base + 'export {default as text} from "second";');
    await compile();
    expect(receipts).toBe(6);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
