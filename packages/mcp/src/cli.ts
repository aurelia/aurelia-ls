import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod/v4';
import { CANDIDATE_PROFILE, FREEZE_PROFILE } from '@aurelia-ls/semantic-runtime';
import { createAureliaToolSession } from './surface.js';
import { serializeAureliaMcpError, type SerializedAureliaMcpError } from './tool-errors.js';
import type { AureliaToolOperation } from './tools.js';

const lineRequest = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict();

function commandName(name: string): string {
  return name.startsWith('aurelia_') ? name.slice('aurelia_'.length).replaceAll('_', '-') : name;
}

function lookup(operations: readonly AureliaToolOperation[], command: string): AureliaToolOperation {
  const operation = operations.find(tool => tool.name === command || commandName(tool.name) === command);
  if (!operation) {
    const hint = command === 'router-migration' || command === 'aurelia_router_migration'
      ? 'Use migration --help for the unified comparison.'
      : 'Use list for task commands. For the previous interface, use --expert list.';
    throw new Error(`Unknown command '${command}'. ${hint}`);
  }
  return operation;
}

// A repeatable CLI flag takes a single path. JSON/MCP take an array;
// derive both help and parsing from this one mapping.
const workspaceLists = [
  { flag: '--projectRootHint', field: 'projectRootHints' },
  { flag: '--excludedWorkspaceRoot', field: 'excludedWorkspaceRoots' },
] as const;

export function describeCommand(operation: AureliaToolOperation, json: boolean, tasks: boolean): string {
  const { name, description, inputSchema } = operation;
  const schema = z.toJSONSchema(inputSchema, { target: 'draft-7' });
  const defaultRoot = tasks && 'workspaceRoot' in inputSchema.shape;
  const scope = 'MCP field schema. Required combinations and selector conflicts are also checked when invoked.';
  if (json) return JSON.stringify({ name, description, inputSchema: schema, schemaScope: scope,
    ...(defaultRoot ? { cliDefaults: { workspaceRoot: '.' } } : {}) }, null, 2);
  return [
    `${commandName(name)} (${name}): ${description}`,
    ...(name === 'aurelia_explain' ? [
      'Inspect the link value or the first argument of a router call. Lookup is the starting table, not a live trace.',
      'On getRouteParameters, a template key or a loading/canLoad input, --view navigation requests saved examples. These are not live values.',
      'Start --jsonl before paging placements or examples.',
    ] : []),
    ...(name === 'aurelia_check' ? [
      'Inspect templateScope before trusting zero rows. Authoring only? Verify registration. No matching template? Check its import.',
      'This command reads disk. Compare VS Code’s Aurelia: Check Active File after saving the relevant files.',
    ] : []),
    ...(name === 'aurelia_rename' ? [
      'For known references, omit --newName, --expectedText, --view and paging. Candidates are not edits.',
      'Use --jsonl from the start for candidateCall, nextCall and recheckCall. A recheck establishes freshness, not behavior.',
    ] : []),
    ...(name === 'aurelia_migration' ? [
      'For multiple pages start with --jsonl. Send each entire nextCall in the same process. Remove filters before judging the whole project.',
    ] : []),
    'Input: --input <JSON object> or --input - for stdin. Required fields marked *. ' + scope,
    ...Object.entries(schema.properties ?? {}).map(([key, field]) => {
      if (defaultRoot && key === 'workspaceRoot') return '  --workspaceRoot: optional, defaults to the current directory.';
      const description = typeof field === 'object' ? field.description ?? '' : '';
      if (key === 'page') return `  --pageSize / --pageCursor: ${description} 0 for totals. Start paging in --jsonl. A new process can invalidate the cursor.`;
      const list = workspaceLists.find(item => item.field === key);
      if (list) return `  ${list.flag} <path> (repeatable): ${description}`;
      const choices = typeof field !== 'object' ? '' : field.enum ? ' Choices: ' + field.enum.join(', ')
        : field.const !== undefined ? ' Value: ' + String(field.const) : '';
      return `  ${tasks ? '--' : ''}${key}${schema.required?.includes(key) ? '*' : ''}: ${description}${choices}`;
    }),
    'Use --help --json for exact nested fields and enum values.',
  ].join('\n');
}

/** One managed adapter per process. Line mode is sequential so a client can
 * follow a cursor in the same session, just as on a stdio connection. */
async function runLines(operations: readonly AureliaToolOperation[], cwd: string, tasks: boolean): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let result: unknown;
    try {
      const { name, arguments: args } = lineRequest.parse(JSON.parse(line));
      const operation = lookup(operations, name);
      if (tasks) validateInvocationInput(commandName(operation.name), args);
      normalizeInvocationPaths(args, cwd, tasks && 'workspaceRoot' in operation.inputSchema.shape);
      result = (await operation.invoke(args)).structuredContent;
    } catch (error) {
      result = { error: serializeInvokeError(error) };
      process.exitCode = 1;
    }
    if (!process.stdout.write(JSON.stringify(result) + '\n')) await once(process.stdout, 'drain');
  }
}

export async function runAureliaCli(args: readonly string[], defaultMode: OutputMode, cwd: string): Promise<void> {
  const tasks = args[0] !== '--expert';
  // --tasks is accepted for callers of the development preview.
  if (!tasks || args[0] === '--tasks') args = args.slice(1);
  const { operations, dispose } = createAureliaToolSession(tasks ? 'tasks' : 'expert');
  try {
    const command = args[0];
    if (!command || command === '--help' || command === '-h') {
      process.stdout.write((tasks ? taskUsage(operations) : usage()) + '\n');
    } else if (command === 'list') {
      const menu = operations.map(({ name, description }) => ({ name, command: commandName(name), description }));
      if (args.slice(1).some(arg => arg !== '--json' && arg !== '--text')) throw new Error('Use list [--json | --text].');
      process.stdout.write((args.includes('--json') ? JSON.stringify(menu, null, 2)
        : menu.map(row => row.command + ': ' + row.description).join('\n')) + '\n');
    } else if (command === '--jsonl' && args.length === 1) {
      await runLines(operations, cwd, tasks);
    } else {
      const operation = lookup(operations, command);
      if (args.includes('--help') || args.includes('-h')) {
        process.stdout.write(describeCommand(operation, args.includes('--json'), tasks) + '\n');
        return;
      }
      const { input, outputMode } = parseInvocation(operation, args.slice(1), defaultMode, tasks);
      if (operation.name === 'aurelia_check' && (input.view === 'baseline' || input.since != null)) {
        throw new Error('Diagnostic comparisons need one retained session. Use --jsonl for both the baseline and the check after saving.');
      }
      normalizeInvocationPaths(input, cwd, tasks && 'workspaceRoot' in operation.inputSchema.shape);
      const result = await operation.invoke(input);
      const output = outputMode === 'text'
        ? result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
        : JSON.stringify(result.structuredContent, null, 2);
      process.stdout.write(output + '\n');
    }
  } finally {
    await dispose();
  }
}

export function printCliFailure(error: unknown): void {
  process.stderr.write(JSON.stringify({ error: serializeInvokeError(error) }, null, 2) + '\n');
  process.exitCode = 1;
}

type OutputMode = 'json' | 'text';

/** The operation owns the accepted fields and their domains. The CLI
 * only decodes scalar spellings and the convenience aliases for nested
 * selectors. All paths (flags, JSON and line mode) still go through invoke. */
export function parseInvocation(operation: AureliaToolOperation, args: readonly string[], defaultMode: OutputMode, tasks = false) {
  const command = commandName(operation.name);
  const fields = operation.inputSchema.shape;
  const input = Object.create(null) as Record<string, unknown>;
  let outputMode = defaultMode;
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    const list = workspaceLists.find(item => item.flag === key);
    const take = () => requireValue(args, i++, key);
    if (key === '-' || looksLikeJsonObject(key) || key === '--input') {
      Object.assign(input, parseJsonInput(key === '--input' ? take() : key));
    } else if (key === '--text' || key === '--json') {
      outputMode = key === '--text' ? 'text' : 'json';
    } else if (key === '--output') {
      outputMode = parseOutputMode(take(), key);
    } else if (key === '--workspaceRoot') {
      workspaceFlagTarget(command, input).workspaceRoot = take();
    } else if (list) {
      addStringListValue(workspaceFlagTarget(command, input), list.field, take());
    } else if (key === '--sourceFilePath' && Object.hasOwn(fields, 'sourceFilePaths')) {
      addStringListValue(input, 'sourceFilePaths', take());
    } else if (key === '--authoringTemplateSourceFile') {
      addStringListValue(input, 'authoringTemplateSourceFiles', take());
    } else if (key === '--continuationIntent' || key === '--continuationIntents') {
      addStringListValues(input, 'continuationIntents', take());
    } else if (key === '--cursor') {
      input.cursor = parseCursor(take());
    } else if (key === '--sourceFile') {
      input.sourceFile = { filePath: take() };
    } else if (key === '--source.filePath' || key === '--source.offset') {
      input.source = {
        ...(typeof input.source === 'object' && input.source != null ? input.source : {}),
        [key.slice('--source.'.length)]: key === '--source.offset' ? parseNonNegativeInteger(take(), key) : take(),
      };
    } else if (/^--(?:page|projectPage)(?:Size|Cursor|\.size|\.cursor)$/u.test(key)) {
      const field = key.startsWith('--projectPage') ? 'projectPage' : 'page';
      const page = input[field];
      input[field] = {
        ...(typeof page === 'object' && page != null ? page : {}),
        ...(/size$/iu.test(key) ? { size: parseNonNegativeInteger(take(), key) } : { cursor: take() }),
      };
    } else {
      const name = key.slice(2);
      let field: unknown = key.startsWith('--') && Object.hasOwn(fields, name) ? fields[name] : null;
      while (field instanceof z.ZodOptional || field instanceof z.ZodNullable) field = field.unwrap();
      if (field instanceof z.ZodBoolean) {
        const next = args[i + 1];
        input[name] = next == null || next.startsWith('--') ? true : parseBoolean(take(), key);
      } else if (field instanceof z.ZodNumber) {
        input[name] = parseNonNegativeInteger(take(), key);
      } else if (field instanceof z.ZodString || field instanceof z.ZodEnum || field instanceof z.ZodLiteral) {
        input[name] = take();
      } else {
        if (command === 'framework' && key === '--compareTo') throw new Error(compareHint);
        throw new Error(`Unknown argument '${key}'. Use ${tasks ? '' : '--expert '}${command} --help for its input schema.`);
      }
    }
  }
  validateInvocationInput(command, input);
  return { input, outputMode };
}

function parseOutputMode(value: string, key: string): OutputMode {
  if (value === 'json' || value === 'text') {
    return value;
  }
  throw new Error(`${key} expects json or text.`);
}

const compareHint = 'Use migration --compareTo <target> to compare. See migration --help.';

function validateInvocationInput(command: string, input: Record<string, unknown>): void {
  if (command === 'framework' && input.compareTo != null) {
    throw new Error(compareHint);
  }
  if (command === 'router-overview' && input.page != null) {
    throw new Error('router-overview uses --rowPageSize because it samples multiple row families; use app-query with a specific router query kind when you need cursor paging.');
  }
}

function parseCursor(raw: string): { filePath: string; line: number; character: number; offset?: number } {
  const parts = raw.split(':');
  const trailingNumbers: string[] = [];
  while (parts.length > 0 && trailingNumbers.length < 3) {
    const value = parts.at(-1);
    if (value == null || !/^\d+$/.test(value)) {
      break;
    }
    trailingNumbers.unshift(value);
    parts.pop();
  }
  if (trailingNumbers.length < 2 || parts.length === 0) {
    throw new Error(`Cursor must use file:line:character[:offset], received '${raw}'.`);
  }
  const filePath = parts.join(':');
  const [line, character, offset] = trailingNumbers.length === 3
    ? trailingNumbers
    : [trailingNumbers[0], trailingNumbers[1], undefined];
  return {
    filePath,
    line: Number.parseInt(line ?? '', 10),
    character: Number.parseInt(character ?? '', 10),
    ...(offset == null ? {} : { offset: Number.parseInt(offset, 10) }),
  };
}

function normalizeInvocationPaths(input: Record<string, unknown>, cwd: string, defaultRoot: boolean): void {
  const root = (value: string) => {
    if (!value) throw new Error('Empty workspaceRoot. Supply a directory or use "." for the current directory.');
    return path.resolve(cwd, value);
  };
  if (defaultRoot && input.workspaceRoot === undefined) input.workspaceRoot = cwd;
  if (typeof input.workspaceRoot === 'string') {
    input.workspaceRoot = root(input.workspaceRoot);
  }
  if (
    input.workspace != null
    && typeof input.workspace === 'object'
    && !Array.isArray(input.workspace)
    && typeof (input.workspace as Record<string, unknown>).workspaceRoot === 'string'
  ) {
    const workspace = input.workspace as Record<string, unknown>;
    workspace.workspaceRoot = root(workspace.workspaceRoot as string);
  }
}

function workspaceFlagTarget(command: string, input: Record<string, unknown>): Record<string, unknown> {
  if (command !== 'analysis-cache-overview' && command !== 'clear-analysis-cache') {
    return input;
  }
  const current = input.workspace;
  if (current == null) {
    const workspace: Record<string, unknown> = {};
    input.workspace = workspace;
    return workspace;
  }
  if (typeof current !== 'object' || Array.isArray(current)) {
    throw new Error(`Cache workspace selector must be an object before applying workspace flags.`);
  }
  return current as Record<string, unknown>;
}

function requireValue(args: readonly string[], index: number, key: string): string {
  const value = args[index + 1];
  if (value == null) {
    throw new Error(`Missing value for ${key}.`);
  }
  return value;
}

function taskUsage(operations: readonly AureliaToolOperation[]): string {
  return [
    'Usage: node au-query.js <command> [--workspaceRoot <app>] [options]',
    'Use --expert as the first argument only for the previous specialist interface.',
    'Saved files. Workspace defaults to the current directory. No project execution or writes.',
    'Repeat --projectRootHint or --excludedWorkspaceRoot for explicit workspace boundaries. Paths are relative to workspaceRoot or absolute.',
    ...operations.map(tool => commandName(tool.name) + ': ' + tool.description),
    'Examples (zero-based UTF-16 line and character):',
    '  node au-query.js map --view projects',
    '  node au-query.js map --query invoice',
    '  node au-query.js check --view summary',
    '  node au-query.js check --filePath src/app.html',
    '  node au-query.js framework',
    '  node au-query.js framework --view packages --packageName "@aurelia/router"',
    '  node au-query.js framework --view build',
    '  node au-query.js migration --compareTo 2.0.0-rc.2',
    '  node au-query.js migration --compareTo 2.0.0-rc.2 --area routing --pageSize 0',
    'Compare with the unreleased Aurelia 2.0 candidate on the same saved source:',
    `  node au-query.js migration --compareTo ${CANDIDATE_PROFILE}`,
    `  node au-query.js migration --compareTo ${CANDIDATE_PROFILE} --view navigation --pageSize 0`,
    `Use ${FREEZE_PROFILE} only for the earlier preview. Neither pin selects a published release.`,
    'More examples:',
    '  node au-query.js explain --filePath src/app.html --line 2 --character 12',
    '  node au-query.js rename --filePath src/item.ts --line 5 --character 4 --newName title',
    '  node au-query.js find-guidance --query "custom element"',
    'Use <command> --help [--json] for its inputs. Pass --json for structured content or --input - for stdin.',
    'node au-query.js --jsonl accepts one {"name":"…","arguments":{…}} per line in a retained session.',
    'For example, send {"name":"map","arguments":{"view":"projects"}} then send each nextCall in the same process.',
    'For a before/after check use view=baseline in that session, save your edits, then send its compareCall.',
  ].join('\n');
}

function usage(): string {
  return [
    'Usage: node au-query.js --expert <command> [--workspaceRoot <path>] [options]',
    'Use --expert list for the operation menu, or --expert <command> --help for its input schema.',
    'Public tool names such as aurelia_app_query and aurelia_app_diagnostics are accepted as aliases.',
    'For framework versions, use --expert project-configurations --workspaceRoot <path> --view framework --projectKey <key from workspace-overview --projectPageSize 10> [--compareTo <target>].',
    `For candidate navigation only, use --expert project-configurations --workspaceRoot <path> --view router-migration --projectKey <key> --compareTo ${CANDIDATE_PROFILE}. Filters: --kind, --status, --owner, --source.filePath, --source.offset, --rowId, --siteId.`,
    'Use --text for the same text as MCP, --json for structured content, --input - to read a JSON object from stdin.',
    'Use --expert --jsonl for a retained session: one {"name":"…","arguments":{…}} per line, one structured response per line.',
    'Use --input <json> or a positional JSON object for nested arguments. Use --field value for scalar fields, --flag [true|false] for booleans.',
    'Aliases: --projectRootHint, --excludedWorkspaceRoot, --authoringTemplateSourceFile and --continuationIntent may repeat. So may --sourceFilePath on project-configurations.',
    'Use --cursor file:line:character[:offset], --sourceFile path, --pageSize/--page.size, --pageCursor/--page.cursor or --projectPageSize/--projectPage.size, --projectPageCursor/--projectPage.cursor.',
  ].join('\n');
}

function looksLikeJsonObject(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('{') && trimmed.endsWith('}');
}

function parseJsonInput(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value === '-' ? readFileSync(0, 'utf8').replace(/^\uFEFF/u, '') : value);
  if (parsed == null || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('JSON input must be an object.');
  }
  return parsed as Record<string, unknown>;
}

function addStringListValue(input: Record<string, unknown>, key: string, value: string): void {
  const existing = input[key];
  if (Array.isArray(existing)) {
    existing.push(value);
    return;
  }
  input[key] = [value];
}

function addStringListValues(input: Record<string, unknown>, key: string, value: string): void {
  // PowerShell can hand pnpm an unquoted comma-separated path list as one space-joined token.
  // Continuation intent lists are symbolic values and should not contain spaces, so accept both separators here.
  for (const part of value.split(/[,\s]+/u)) {
    const trimmed = part.trim();
    if (trimmed !== '') {
      addStringListValue(input, key, trimmed);
    }
  }
}

function parseBoolean(value: string, key: string): boolean {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new Error(`${key} expects true or false.`);
}

function parseNonNegativeInteger(value: string, key: string): number {
  const parsed = /^\d+$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
  if (Number.isInteger(parsed) && parsed >= 0) {
    return parsed;
  }
  throw new Error(`${key} expects a non-negative integer.`);
}

function serializeInvokeError(error: unknown): SerializedAureliaMcpError {
  if (error instanceof z.ZodError) {
    return {
      name: 'ZodError',
      message: formatZodError(error),
    };
  }
  return serializeAureliaMcpError(error);
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length === 0 ? 'input' : issue.path.join('.');
      if (issue.code === 'invalid_value') {
        if (path === 'compareTo') return `compareTo: choose a specific target: ${issue.values.join(', ')}.`;
        if (path === 'queryKind') {
          return 'queryKind: unsupported query kind; run app-query-catalog for supported values.';
        }
        if (path === 'analysisDepth') {
          return 'analysisDepth: unsupported depth; use runtime-topology, binding-targets, or binding-observation.';
        }
        if (path === 'applicationEntrypointPolicy') {
          return 'applicationEntrypointPolicy: unsupported policy; use require-single-graph or aggregate-independent-graphs.';
        }
        if (path === 'detail') {
          return `detail: unsupported projection detail; use ${issue.values.join(' or ')}.`;
        }
        if (path === 'diagnosticProjection') {
          return 'diagnosticProjection: unsupported policy; use available-products or type-projection.';
        }
        if (path === 'appRetention') {
          return 'appRetention: unsupported policy; use profile-default, retain-app, or dispose-app.';
        }
        return `${path}: invalid value.`;
      }
      if (issue.code === 'unrecognized_keys') {
        return `${path}: unrecognized key(s) ${issue.keys.join(', ')}.`;
      }
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}
