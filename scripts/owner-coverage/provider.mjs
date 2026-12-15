// Vitest fills explicitly included but unobserved files with zero counters and remaps
// both source and output to TS. Retain the selected script identities before that step.
import v8 from '@vitest/coverage-v8';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export default {
  ...v8,
  async getProvider() {
    const provider = await v8.getProvider();
    const onSuite = provider.onAfterSuiteRun.bind(provider);
    const { directory, source, emitted } = JSON.parse(process.env.AURELIA_OWNER_RUN);
    provider.onAfterSuiteRun = suite => {
      const observed = suite.coverage.result.filter(({ url }) => [source, emitted].some(file =>
        path.relative(path.resolve(file), fileURLToPath(url)) === ''));
      const scripts = observed.map(({ url, functions }) => ({
        url,
        functions: functions.map(f => ({ name: f.functionName, count: f.ranges[0].count })),
      }));
      writeFileSync(path.join(directory, 'execution.json'), JSON.stringify({
        pid: process.pid, tests: suite.testFiles, scripts,
      }, null, 2), { flag: 'wx' });
      return onSuite({ ...suite, coverage: { ...suite.coverage, result: observed } });
    };
    return provider;
  },
};
