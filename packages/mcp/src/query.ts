#!/usr/bin/env node
import { printCliFailure, runAureliaCli } from './cli.js';

await runAureliaCli(process.argv.slice(2), 'text', process.cwd()).catch(printCliFailure);
