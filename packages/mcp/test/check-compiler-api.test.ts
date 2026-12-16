import { expect, test } from 'vitest';
import { supportsCompilerApi } from '../src/check-compiler-api.js';

test('check the loaded compiler, not a package alias or the application compiler', () => {
  const createProgram = () => { throw new Error('Probing the API must not create a program'); };
  for (const version of ['5.9.0', '5.9.3', '5.10.0', '6.0.3', '6.1.0+build.4']) {
    expect(supportsCompilerApi({ version, createProgram }), version).toBe(true);
  }
  for (const version of [undefined, '5.8.3', '5.9.0-rc', '6.0.0-beta.1', '7.0.0', '6.0', '6.0.invalid']) {
    expect(supportsCompilerApi({ version, createProgram }), String(version)).toBe(false);
  }
  expect(supportsCompilerApi({ version: '6.0.3' })).toBe(false);
});
