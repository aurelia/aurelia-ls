import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const packageFile = /^packages\/([a-z0-9][a-z0-9-]*)\/(src|test)\/((?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.ts)$/u;

function exactFile(root, relative) {
  const file = path.join(root, relative);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw new Error(`Missing coverage input: ${relative}`);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(file) !== file) {
    throw new Error(`Expected an unaliased regular coverage input: ${relative}`);
  }
  return file;
}

export function inspectTest(root, test) {
  const match = typeof test === 'string' && packageFile.exec(test);
  if (!match || match[2] !== 'test' || !test.endsWith('.test.ts')) {
    throw new Error(`Expected an exact packages/<package>/test/...test.ts path: ${test}`);
  }
  return digest(readFileSync(exactFile(root, test)));
}

function rejectDiagnostics(errors) {
  const error = errors[0];
  if (error) throw new Error(`Coverage input TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`);
}

// Check the selected file against its package configuration, not the age of an
// out directory. Keep NodeNext package format inference but emit just this file
// in memory. This is not a typecheck or proof of the rest of the build.
export function inspectOwner(root, source) {
  const match = typeof source === 'string' && packageFile.exec(source);
  if (!match || match[2] !== 'src' || source.endsWith('.d.ts') || source.includes('.test.') || source.includes('/test/')) {
    throw new Error(`Expected an exact packages/<package>/src/...ts implementation path: ${source}`);
  }
  const pkg = 'packages/' + match[1];
  const emitted = pkg + '/out/' + match[3].slice(0, -3) + '.js';
  const map = emitted + '.map';
  const file = exactFile(root, source);
  const config = ts.getParsedCommandLineOfConfigFile(exactFile(root, pkg + '/tsconfig.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => rejectDiagnostics([error]),
  });
  rejectDiagnostics(config.errors);
  if (!config.fileNames.includes(file.replaceAll(path.sep, '/'))) {
    throw new Error(`Coverage owner not selected by package tsconfig: ${source}`);
  }
  const outputs = new Map();
  const program = ts.createProgram([file], {
    ...config.options, noResolve: true, noLib: true, lib: undefined, types: [], noCheck: true,
    composite: false, incremental: false, declaration: false,
  });
  rejectDiagnostics(program.getOptionsDiagnostics());
  rejectDiagnostics(program.getSyntacticDiagnostics());
  const unit = program.getSourceFile(file);
  if (!unit) throw new Error(`Could not read coverage owner: ${source}`);
  const result = program.emit(unit, (name, text, bom) => {
    const key = path.relative(root, name).replaceAll(path.sep, '/');
    if (outputs.has(key)) throw new Error(`Ambiguous emit for coverage input: ${key}`);
    outputs.set(key, Buffer.from(bom ? '\uFEFF' + text : text));
  });
  rejectDiagnostics(result.diagnostics);
  if (result.emitSkipped || outputs.size !== 2 || !outputs.has(emitted) || !outputs.has(map)) {
    throw new Error(`Expected one JS and source map pair at ${emitted} from the package tsconfig`);
  }
  const input = readFileSync(file);
  if (input.toString('utf8').replace(/^\uFEFF/u, '') !== unit.text) throw new Error(`Coverage source drift: ${source}`);
  const js = readFileSync(exactFile(root, emitted));
  const mapping = readFileSync(exactFile(root, map));
  if (!outputs.get(emitted).equals(js)) throw new Error(`Stale or mismatched coverage JS: ${emitted}`);
  if (!outputs.get(map).equals(mapping)) throw new Error(`Stale or mismatched coverage map: ${map}`);
  const { sources, sourceRoot } = JSON.parse(mapping);
  if (!js.toString('utf8').trimEnd().endsWith('//# sourceMappingURL=' + path.basename(map))
    || sources.length !== 1 || sourceRoot || path.resolve(root, path.dirname(map), sources[0]) !== file) {
    throw new Error(`Expected a single adjacent mapping to ${source} in ${map}`);
  }
  return { source, emitted, map, sha256: { source: digest(input), emitted: digest(js), map: digest(mapping) } };
}
