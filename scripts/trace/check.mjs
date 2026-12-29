// Offline; no worker, build, editor or launcher.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkReport, readReport } from './report.mjs';

const directory = process.argv[2];
assert(directory, 'Use node scripts/trace/check.mjs DIRECTORY');
const evidence = readReport(directory);
const saved = JSON.parse(readFileSync(path.join(directory, 'report.json')));
assert.deepEqual(saved, JSON.parse(JSON.stringify({ ...evidence.report, profiles: evidence.profiles })));
const calls = path.join(directory, 'calls.json');
if (existsSync(calls)) assert.deepEqual(JSON.parse(readFileSync(calls)), evidence.calls);
checkReport(evidence);
console.log('Reconciled', saved.used, 'events in', saved.rows.length, 'messages.');
