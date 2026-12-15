// Vitest fills explicitly included but unobserved files with zero counters and remaps
// both source and output to TS. Retain the selected script identities before that step.
import v8 from '@vitest/coverage-v8';
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { hasViteWrapper } from './evidence.mjs';

export default {
  ...v8,
  async getProvider() {
    const provider = await v8.getProvider();
    const onSuite = provider.onAfterSuiteRun.bind(provider);
    const { directory, source, emitted } = JSON.parse(process.env.AURELIA_OWNER_RUN);
    const files = [source, emitted].map(file => path.resolve(file));
    const urls = files.map(file => pathToFileURL(file).href);
    provider.onAfterSuiteRun = suite => {
      // Vite can encode a module's ?query or #fragment into its file name.
      // Include such instances in ambiguity detection, never as the canonical
      // script. Dropping one here could turn its calls into a false --miss.
      const observed = suite.coverage.result.filter(({ url }) => {
        const name = fileURLToPath(url);
        return files.some(file => (!name[file.length] || /[?#]/u.test(name[file.length]))
          && path.relative(file, name.slice(0, file.length)) === '');
      });
      const scripts = observed.map(({ url, functions, startOffset }) => ({
        url, startOffset, scriptLength: functions[0].ranges[0].endOffset,
        functions: functions.map(f => ({ name: f.functionName, count: f.ranges[0].count })),
      }));
      writeFileSync(path.join(directory, 'execution.json'), JSON.stringify({
        pid: process.pid, tests: suite.testFiles, scripts,
      }, null, 2), { flag: 'wx' });
      // Keep native/ambiguous evidence for diagnosis, but never let it turn
      // into a plausible-looking source report, even in a failed run.
      const result = scripts.length === 1 && urls.includes(scripts[0].url) && hasViteWrapper(scripts[0]) ? observed : [];
      return onSuite({ ...suite, coverage: { ...suite.coverage, result } });
    };
    return provider;
  },
};
