import { mkdirSync } from 'node:fs';
import path from 'node:path';
import base from '../../vitest.config.ts';

const { directory, test } = JSON.parse(process.env.AURELIA_OWNER_RUN);
const reportsDirectory = path.join(directory, 'report');
// Never reuse or clean a previous results directory (including Vitest's .tmp).
mkdirSync(reportsDirectory);

export default {
  ...base,
  cacheDir: path.join(directory, 'cache'),
  test: {
    ...base.test,
    include: [test],
    setupFiles: [path.join(import.meta.dirname, 'worker.mjs')],
    cache: false,
    pool: 'forks',
    coverage: {
      ...base.test.coverage,
      enabled: true,
      provider: 'custom',
      customProviderModule: path.join(import.meta.dirname, 'provider.mjs'),
      reportsDirectory,
      clean: false,
      // The provider selects observed scripts before conversion. Including both
      // aliases here would also merge synthetic zero rows for the unused twin.
      include: undefined,
      reporter: ['json-summary'],
    },
  },
};
