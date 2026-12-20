import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { defaultHistory, generateHistory, profiles, validHistory } from './generate.mjs';
import { runHistory } from './run.mjs';

const string = { type: 'string' };
const flag = { type: 'boolean' };
const { values } = parseArgs({ options: {
  profile: string, seed: string, steps: string, count: string, actions: string, replay: string,
  out: string, 'max-trials': string, confirmations: string, smallest: flag, 'no-reduce': flag, help: flag,
} });
if (values.help) {
  console.log(`node scripts/application-histories/explore.mjs
  [--profile ${profiles.join('|')}] [--seed ${defaultHistory.seed} --steps ${defaultHistory.length} --count 1 | --actions day,night,inspect]
  [--replay report.json [--smallest]] [--out new-report.json]
  [--max-trials 96 --confirmations 2 | --no-reduce]`);
  process.exit(0);
}

function integer(key, fallback, min = 1) {
  const value = values[key];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
    throw new Error('Invalid --' + key);
  }
  return Number(value);
}

const schema = 'dispatch-history/1';
function cases() {
  if (values.replay !== undefined) {
    if (['profile', 'seed', 'steps', 'count', 'actions'].some(k => values[k] !== undefined)) {
      throw new Error('Replay uses the recorded profile and actions');
    }
    const report = JSON.parse(readFileSync(values.replay, 'utf8'));
    if (report.schema !== schema || !Array.isArray(report.runs)) throw new Error('Unknown history report');
    return report.runs.filter(run => !values.smallest || run.reduction?.minimal === true)
      .map(run => ({ profile: run.profile, steps: values.smallest ? run.reduction.smallest : run.steps }));
  }
  if (values.smallest) throw new Error('--smallest needs --replay');
  const profile = values.profile ?? 'semantic';
  if (values.actions !== undefined) {
    if (['seed', 'steps', 'count'].some(k => values[k] !== undefined)) throw new Error('Choose generated or explicit actions');
    return [{ profile, steps: values.actions.split(',') }];
  }
  const start = integer('seed', defaultHistory.seed, 0), length = integer('steps', defaultHistory.length);
  return Array.from({ length: integer('count', 1) }, (_, index) => {
    const seed = start + index;
    return { profile, seed, steps: generateHistory(profile, seed, length) };
  });
}

const inputs = cases();
if (!inputs.length || !inputs.every(c => validHistory(c.profile, c.steps))) {
  throw new Error('No valid history to run; check the profile, actions and prerequisites');
}
const options = {
  reduce: !values['no-reduce'], maxTrials: integer('max-trials', 96), confirmations: integer('confirmations', 2),
};
if (values.out !== undefined && existsSync(values.out)) throw new Error('Choose a new report path');
const report = { schema, node: process.version, runs: [] };
for (const input of inputs) {
  const { initial, reduction } = await runHistory(input, options);
  report.runs.push({ ...input, initial, reduction });
  console.error(input.profile, input.seed ?? 'replay', initial.status, initial.signature ?? '',
    reduction?.status ?? '', (reduction?.smallest ?? input.steps).join(','));
  if (initial.status !== 'pass') process.exitCode = 1;
}
const json = JSON.stringify(report, null, 2);
if (values.out !== undefined) writeFileSync(values.out, json + '\n', { flag: 'wx' });
else console.log(json);
