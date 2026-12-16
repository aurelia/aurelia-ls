// Start in the external app. Load the observer only *after* the installed
// consumer has finished building, and compare the unmodified Vite result.
import { writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { output, evidence, graph } = await import(pathToFileURL(resolve('../private-consumer.mts')).href);
const { verifyBuildOutput } = await import('../out/delivery.js');
const lane = process.argv[2];
const written = await verifyBuildOutput(output, resolve('dist', lane));
// A file in the application root can become an input to the next build.
// Keep all evidence outside both the source tree and the served directories.
const file = resolve('..', basename(process.cwd()) + '-' + lane + '.json');
writeFileSync(file, JSON.stringify({ written, evidence, graph }), { flag: 'wx' });
