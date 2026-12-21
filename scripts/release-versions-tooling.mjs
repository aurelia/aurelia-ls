// Common input for the opt-in development-server and hot-application checks.
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { install, npm, read, sha } from './release-hosts/install.mjs';
import { freezeIdentity, localInput } from './release-versions-freeze.mjs';
import { checkVersionPackage, nativePlan, published } from './release-versions-matrix.mjs';

export function toolingMatrix() {
  const { values } = parseArgs({ options: {
    offline: { type: 'boolean' }, freeze: { type: 'string' }, candidate: { type: 'string' },
  } });
  const censusFile = new URL('./release-census.json', import.meta.url);
  const census = read(censusFile);
  const local = localInput(values);
  const plan = nativePlan(census, [], local?.pin);
  return {
    census, censusFile,
    versions: { ...published, ...(local && { [plan.local]: published.rc2 }) },
    identity: { census: sha(censusFile), ...(local && { [plan.local]: freezeIdentity(local.pin) }) },
    dependency(label, name, fallback) {
      if (label !== plan.local) return fallback;
      const specifier = local.overrides[name];
      assert.match(specifier, /^file:/, name);
      return specifier;
    },
    install(dir, label) {
      const flags = ['--strict-peer-deps'];
      if (label === plan.local) {
        // Use the same clean, lockfile-based replay as the production fixture.
        for (let i = 0; i < 2; i++) install(dir, values.offline, [...flags, '--package-lock-only']);
        const file = path.join(dir, 'package-lock.json');
        const lock = sha(file);
        const result = npm(dir, ['ci', '--ignore-scripts', '--no-fund', '--no-audit', '--engine-strict',
          '--fetch-retries=1', values.offline ? '--offline' : '--prefer-offline', ...flags]);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(sha(file), lock);
      } else {
        install(dir, values.offline, flags);
      }
      const { packages } = read(path.join(dir, 'package-lock.json'));
      for (const [id, entry] of Object.entries(packages)) {
        const name = id.split('node_modules/').at(-1);
        if (!name.startsWith('@aurelia/') && name !== 'aurelia') continue;
        if (label === plan.local) assert.equal(id, 'node_modules/' + name, 'Unexpected nested framework: ' + id);
        const directory = path.join(dir, id);
        checkVersionPackage(plan, label, directory, {
          name, ...entry, esmSha256: sha(path.join(directory, 'dist/esm/index.mjs')),
        });
      }
      return packages;
    },
  };
}
