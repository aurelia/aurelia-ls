import { expect, test } from 'vitest';
import { describeCommand, parseInvocation } from '../src/cli.js';
import { AureliaMcpSemanticRuntimeAdapter } from '../src/runtime-adapter.js';
import { aureliaToolOperations } from '../src/tools.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

test('every project task advertises the repeatable paths it accepts, without changing JSON array names', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  try {
    const tasks = aureliaTaskOperations(registry).filter(task => 'workspaceRoot' in task.inputSchema.shape);
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) {
      const help = describeCommand(task, false, true);
      if ('page' in task.inputSchema.shape) expect(help).toContain('--jsonl');
      const flags = Array.from(help.matchAll(/(--\w+) <path> \(repeatable\)/gu), match => match[1]!);
      expect(flags).toEqual(['--projectRootHint', '--excludedWorkspaceRoot']);
      expect(help).not.toMatch(/--(?:projectRootHints|excludedWorkspaceRoots)\b/u);
      const parsed = parseInvocation(task, flags.flatMap(flag => [flag, 'one', flag, 'two']), 'text', true);
      expect(parsed.input).toEqual({ projectRootHints: ['one', 'two'], excludedWorkspaceRoots: ['one', 'two'] });
      expect(JSON.parse(describeCommand(task, true, true)).inputSchema.properties).toMatchObject({
        projectRootHints: { type: 'array' }, excludedWorkspaceRoots: { type: 'array' },
      });
    }
    const read = aureliaTaskOperations(registry).find(task => task.name === 'aurelia_read_guidance')!;
    expect(describeCommand(read, false, true)).toMatch(/--view: .*Value: outline/u);
  } finally { await registry.disposeAll(); }
});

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
