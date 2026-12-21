import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { describeCommand, parseInvocation } from '../src/cli.js';
import { AureliaMcpSemanticRuntimeAdapter } from '../src/runtime-adapter.js';
import { aureliaToolOperations } from '../src/tools.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { cli } from './support/entries.js';

test('every project task advertises the repeatable paths it accepts, without changing JSON array names', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  try {
    const tasks = aureliaTaskOperations(registry).filter(task => 'workspaceRoot' in task.inputSchema.shape);
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) {
      const help = describeCommand(task, false, true);
      if ('page' in task.inputSchema.shape) expect(help).toContain('--jsonl');
      if (task.name === 'aurelia_explain') expect(help).toMatch(/getRouteParameters.*--view navigation.*not live values/u);
      if (task.name === 'aurelia_check') expect(help).toMatch(/templateScope.*registration[\s\S]*Check Active File/u);
      if (task.name === 'aurelia_rename') expect(help).toContain('omit --newName, --expectedText');
      if (task.name === 'aurelia_migration') {
        expect(help).toContain('entire nextCall in the same process');
        expect(help).toContain('unreleased 2.0 candidate');
        expect(help).toContain('candidate-5e3888dfe6');
        expect(help).toContain('freeze-5ca34bb1f0');
      }
      const flags = Array.from(help.matchAll(/(--\w+) <path> \(repeatable\)/gu), match => match[1]!);
      expect(flags).toEqual(['--projectRootHint', '--excludedWorkspaceRoot']);
      expect(help).not.toMatch(/--(?:projectRootHints|excludedWorkspaceRoots)\b/u);
      const parsed = parseInvocation(task, flags.flatMap(flag => [flag, 'one', flag, 'two']), 'text', true);
      expect(parsed.input).toEqual({ projectRootHints: ['one', 'two'], excludedWorkspaceRoots: ['one', 'two'] });
      const contract = JSON.parse(describeCommand(task, true, true));
      expect(contract.schemaScope).toContain('field schema');
      expect(contract.cliDefaults).toEqual({ workspaceRoot: '.' });
      expect(contract.inputSchema.properties).toMatchObject({
        projectRootHints: { type: 'array' }, excludedWorkspaceRoots: { type: 'array' },
      });
    }
    const read = aureliaTaskOperations(registry).find(task => task.name === 'aurelia_read_guidance')!;
    expect(describeCommand(read, false, true)).toMatch(/--view: .*Value: outline/u);
  } finally { await registry.disposeAll(); }
});

test('CLI distinguishes the wire shape, implicit cwd, and selector errors without losing later line commands', () => {
  const command = JSON.parse(execFileSync(process.execPath, [cli, 'rename', '--help', '--json'], { encoding: 'utf8' }));
  expect(command).toMatchObject({
    name: 'aurelia_rename', cliDefaults: { workspaceRoot: '.' }, schemaScope: expect.stringContaining('when invoked'),
    description: expect.stringContaining('either offset or both line and character'),
    inputSchema: { additionalProperties: false, required: expect.arrayContaining(['workspaceRoot', 'filePath']),
      properties: { view: { const: 'candidates' } } },
  });
  const requests = [
    { name: 'map', arguments: { workspaceRoot: '' } },
    { name: 'rename', arguments: { filePath: 'app.ts' } },
    { name: 'explain', arguments: { filePath: 'app.html', offset: 1, line: 0, character: 1 } },
    { name: 'check', arguments: { view: 'baseline', page: { size: 0 } } },
    { name: 'read-guidance', arguments: {} },
    { name: 'find-guidance', arguments: {} },
    { name: 'find-guidance', arguments: { view: 'patterns', page: { size: 1 } } },
  ];
  const result = spawnSync(process.execPath, [cli, '--jsonl'], {
    encoding: 'utf8', windowsHide: true, input: requests.map(q => JSON.stringify(q) + '\n').join(''),
  });
  expect(result.status).toBe(1);
  const lines = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  expect(lines).toHaveLength(requests.length);
  for (const [index, problem] of [/Empty workspaceRoot/, /offset/, /not both/, /baseline/, /patternId/, /query/].entries()) {
    expect(lines[index].error.message).toMatch(problem);
    expect(lines[index]).not.toHaveProperty('value');
  }
  expect(lines.at(-1)).toMatchObject({ tool: 'aurelia_find_guidance', value: { page: { returnedRows: 1 } } });
}, 60_000);

test('expert cache lookups reject an empty nested root without losing the next relative workspace', () => {
  const cwd = path.resolve(import.meta.dirname, '../../semantic-runtime/fixtures/pressure');
  const input = ['', './app-pattern-minimal-app'].map(workspaceRoot => JSON.stringify({
    name: 'analysis-cache-overview', arguments: { workspace: { workspaceRoot } },
  })).join('\n') + '\n';
  const result = spawnSync(process.execPath, [cli, '--expert', '--jsonl'], {
    cwd, input, encoding: 'utf8', windowsHide: true,
  });
  expect(result.status, result.stderr).toBe(1);
  const root = path.join(cwd, 'app-pattern-minimal-app');
  expect(result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))).toMatchObject([
    { error: { message: expect.stringContaining('Empty workspaceRoot') } },
    { tool: 'aurelia_analysis_cache_overview', workspaceRoot: root, workspaceDescriptor: { workspaceRoot: root } },
  ]);
}, 60_000);

test('CLI scalar flags follow the selected strict operation, including selectors previously available only as JSON', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  try {
    const operations = [...aureliaToolOperations(new AureliaMcpSemanticRuntimeAdapter(registry)), ...aureliaTaskOperations(registry)];
    const parse = (name: string, ...args: string[]) => {
      const op = operations.find(candidate => candidate.name === 'aurelia_' + name)!;
      const { input } = parseInvocation(op, args, 'text');
      return op.inputSchema.parse(input);
    };
    expect(parse('app_query', '--workspaceRoot', '/app', '--queryKind', 'open-seam-sites',
      '--includeTypeSurfaces', 'false', '--includeAuthoringTemplates', '--authoringTemplateLimit', '0',
      '--openSeamClusterKey', '123', '--openSeamSiteKey', 'false',
      '--cursor', 'C:/app/file.ts:0:1:0', '--page.size', '0', '--pageCursor', 'abcd',
      '--continuationIntent', 'inspect,repair')).toMatchObject({
      queryKind: 'open-seam-sites', includeTypeSurfaces: false, includeAuthoringTemplates: true, authoringTemplateLimit: 0,
      openSeamClusterKey: '123', openSeamSiteKey: 'false',
      cursor: { filePath: 'C:/app/file.ts', line: 0, character: 1, offset: 0 },
      page: { size: 0, cursor: 'abcd' }, continuationIntents: ['inspect', 'repair'],
    });
    expect(parse('project_configurations', '--workspaceRoot', '/app', '--view', 'router-migration',
      '--compareTo', 'redesign-2595', '--projectKey', 'beta', '--source.offset', '0',
      '--source.filePath', '/app/thing.html', '--pageSize', '1')).toMatchObject({
      source: { offset: 0, filePath: '/app/thing.html' }, page: { size: 1 },
    });
    expect(parse('analysis_cache_overview', '--workspaceRoot', '/app', '--projectRootHint', 'a', '--projectRootHint', 'b',
      '--excludedWorkspaceRoot', 'out', '--rowLimit', '0')).toEqual({
      workspace: { workspaceRoot: '/app', projectRootHints: ['a', 'b'], excludedWorkspaceRoots: ['out'] }, rowLimit: 0,
    });
    expect(parse('project_configurations', '--workspaceRoot', '/app', '--sourceFilePath', 'a', '--sourceFilePath', 'b'))
      .toMatchObject({ sourceFilePaths: ['a', 'b'] });
    expect(parse('migration', '--workspaceRoot', '/app', '--compareTo', 'redesign-2595',
      '--kind', 'imperative', '--offset', '0', '--siteId', '123', '--filePath', 'app.ts'))
      .toMatchObject({ siteId: '123', offset: 0, kind: 'imperative' });
    expect(() => parse('migration', '--owner', 'App')).toThrow(/--owner/);
    expect(() => parse('migration', '--offset', '-1')).toThrow(/non-negative/);
    expect(parse('explain', '--workspaceRoot', '/app', '--filePath', 'src/app.html', '--offset', '0'))
      .toMatchObject({ offset: 0 });
    expect(() => parse('framework', '--compareTo', 'installed')).toThrow(/migration --compareTo/);
    expect(() => parse('app_query', '--__proto__', 'x')).toThrow(/Unknown argument/);
    expect(() => parse('app_query', '--includeDeclaration', 'unknown')).toThrow(/true or false/);
    expect(() => parse('app_overview', '--workspaceRoot', '/app', '--diagnosticPageSize', '0')).toThrow();
  } finally { await registry.disposeAll(); }
});
