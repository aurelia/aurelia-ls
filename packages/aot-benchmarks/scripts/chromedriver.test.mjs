import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { resolveBenchmarkBrowserDriverIdentity } from '../out/browser.js';

test('fingerprints the installed pinned ChromeDriver and refuses a browser-major mismatch', async () => {
  const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
  const identity = await resolveBenchmarkBrowserDriverIdentity({ repositoryRoot, browserVersion: '151.0.8123.4' });
  assert.equal(identity.name, 'chromedriver');
  assert.match(identity.version, /^151\.0\.5\/151\./u);
  assert.match(identity.entry.sha256, /^[0-9a-f]{64}$/u);
  await assert.rejects(resolveBenchmarkBrowserDriverIdentity({
    repositoryRoot, browserVersion: '152.0.1.2',
  }), /does not support recorded Chrome/u);
});
