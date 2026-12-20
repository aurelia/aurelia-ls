import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { it } from 'vitest';

// Use native import resolution in a fresh installation rather than the test
// runner's module aliases. Each plugin branch sees a different private dependency.
it('checks compatibility and searches styles from the importing plugin, not its require sibling', () => {
  const root = mkdtempSync(join(tmpdir(), 'aot-conventions-'));
  const write = (file: string, value: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  const plugin = join(root, 'node_modules/@aurelia/vite-plugin');
  const manifest = (name: string, version: string) => JSON.stringify({
    name, version, exports: { import: './dist/esm/index.mjs', require: './dist/cjs/index.cjs' },
  });
  try {
    write(join(root, 'package.json'), '{"type":"module"}');
    for (const file of ['compiler-target.js', 'aot-vite-error.js', 'framework-links.js', 'watch-inputs.js']) {
      copyFileSync(join(import.meta.dirname, '../out', file), join(root, file));
    }
    write(join(plugin, 'package.json'), manifest('@aurelia/vite-plugin', '2.0.0-rc.2'));
    for (const branch of ['cjs', 'esm']) {
      const owner = join(plugin, 'dist', branch);
      write(join(owner, branch === 'esm' ? 'index.mjs' : 'index.cjs'),
        branch === 'esm' ? 'export { marker } from "@aurelia/plugin-conventions"' : '');
      const child = join(owner, 'node_modules/@aurelia/plugin-conventions');
      write(join(child, 'package.json'), manifest('@aurelia/plugin-conventions', branch === 'esm' ? '2.0.0-rc.2' : '2.0.0-rc.1'));
      write(join(child, 'dist/esm/index.mjs'), `export const marker = ".${branch}"`);
      write(join(child, 'dist/cjs/index.cjs'),
        `exports.preprocessOptions = () => ({enableConventions:true,templateExtensions:[".html"],cssExtensions:[".${branch}"]})`);
    }
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { marker } from '@aurelia/vite-plugin';
      import { runtimeStyleInputs } from './watch-inputs.js';
      import { checkCompilerPackages } from './compiler-target.js';
      checkCompilerPackages([], undefined);
      assert.deepEqual(runtimeStyleInputs("card.html"), ["card.module" + marker, "card" + marker]);
    `], { cwd: root });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
