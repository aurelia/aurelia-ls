import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

export const frameworkPackages = resolve(import.meta.dirname, '../../../aurelia/packages');

// Keep the facade and its runtime dependencies on the same physical checkout
// in JIT, AOT and the independent Vite controls. Resolving through the linked
// node_modules facade can hide transitive siblings behind a Windows junction.
export function frameworkEsmAliases(...additional: string[]): Record<string, string> {
  const packages = [
    'aurelia', 'kernel', 'runtime-html', 'expression-parser', 'runtime',
    'template-compiler', 'platform', 'platform-browser', ...additional,
  ];
  const aliases = Object.fromEntries(packages.map(name => [
    name === 'aurelia' ? name : '@aurelia/' + name,
    resolve(frameworkPackages, name, 'dist/esm/index.mjs'),
  ]));
  // Match the framework workspace's i18n peer, not the potentially different
  // i18next installed for tooling at the repository root.
  const i18n = aliases['@aurelia/i18n'];
  if (i18n != null) {
    const fromI18n = createRequire(i18n);
    const manifest = fromI18n.resolve('i18next/package.json');
    const { module } = fromI18n(manifest) as { module: string };
    aliases.i18next = resolve(dirname(manifest), module);
  }
  return aliases;
}
