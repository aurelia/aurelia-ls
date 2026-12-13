#!/usr/bin/env node
import { printCliFailure, runAureliaCli } from '../cli.js';

await runAureliaCli(process.argv.slice(2), 'json', process.env.INIT_CWD ?? process.cwd()).catch(printCliFailure);
