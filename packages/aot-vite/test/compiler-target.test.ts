import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { checkCompilerPackages } from '../src/compiler-target.js';

// Supply the recorded SHA-256 values instead of redistributing unpublished framework JS.
vi.mock('node:crypto', () => ({
  hash(algorithm: string, input: string | Buffer, format: BufferEncoding) {
    expect(algorithm).toBe('sha256');
    return Buffer.from(input.toString(), 'hex').toString(format);
  },
}));

it.each(['freeze', 'candidate'])('rejects incompatible %s entries individually across both targets and all export conditions', profile => {
  const ledger = new URL(`../../../scripts/framework-${profile}.json`, import.meta.url);
  const { label, packages } = JSON.parse(readFileSync(ledger, 'utf8')) as {
    label: string; packages: Record<string, { version: string; files: Record<string, string> }>;
  };
  const exclusive = new Set(['@aurelia/runtime', '@aurelia/runtime-html', '@aurelia/template-compiler']);
  const shared = ['aurelia', '@aurelia/kernel', '@aurelia/expression-parser', '@aurelia/vite-plugin', '@aurelia/plugin-conventions'];
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'aot-abi-'));
  try {
    for (const name of [...exclusive, ...shared]) {
      const owner = join(root, name);
      const { version, files } = packages[name]!;
      mkdirSync(owner, { recursive: true });
      writeFileSync(join(owner, 'package.json'), JSON.stringify({ name, version }));
      const entries = Object.entries(files).filter(([file]) => file.endsWith('.mjs') || file.endsWith('.cjs'));
      expect(entries.length).toBeGreaterThan(0);
      for (const [file, digest] of entries) {
        const id = join(owner, file);
        mkdirSync(dirname(id), { recursive: true });
        writeFileSync(id, digest);
        for (const target of ['rc2', 'post-rc2-preview'] as const) {
          const check = () => checkCompilerPackages([id], target);
          if (exclusive.has(name)) expect(check).toThrow(label);
          else expect(check).not.toThrow();
        }
      }
    }

    // A Vite alias can supply different code from the file at the selected ID.
    for (const pkg of exclusive) {
      const file = 'dist/esm/index.mjs';
      const id = join(root, pkg, file);
      const delivery = {
        bundle: {},
        resourceSource: () => undefined,
        read: () => ({ code: packages[pkg]!.files[file]!, exports: ['named'] }),
      };
      writeFileSync(id, '0'.repeat(64));
      expect(() => checkCompilerPackages([id], undefined)).not.toThrow();
      expect(() => checkCompilerPackages([id, join(root, pkg, 'dist/cjs/index.dev.cjs')], undefined)).toThrow(label);
      expect(() => checkCompilerPackages([id], undefined, delivery)).toThrow(label);
      expect(() => checkCompilerPackages([id + '?raw'], undefined, {
        ...delivery, read: () => ({ ...delivery.read(), exports: ['default'] }),
      })).not.toThrow();
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
