#!/usr/bin/env node
import './check-compiler-api.js';
import { printCliFailure, runAureliaCli } from './cli.js';

await runAureliaCli(process.argv.slice(2), 'text', process.cwd()).catch(printCliFailure);
