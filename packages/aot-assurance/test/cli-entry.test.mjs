import { test } from 'node:test';
import { checkCliEntry } from '../../../scripts/check-cli-entry.mjs';

test('repeat-read oracle requires a consumer through physical and linked paths but does not run on import', () => {
  checkCliEntry(new URL('../scripts/repeat-read-oracle.mjs', import.meta.url), [], /Provide a consumer with the private kit/u);
});
