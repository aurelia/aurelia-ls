import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod/v4';
import { LATEST_ROUTER_MIGRATION_TARGET } from '@aurelia-ls/semantic-runtime';
import { AureliaMcpSemanticRuntimeAdapter } from './runtime-adapter.js';
import { serializeAureliaMcpError, type SerializedAureliaMcpError } from './tool-errors.js';
import { aureliaToolOperations, type AureliaToolOperation } from './tools.js';

const lineRequest = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict();

function commandName(name: string): string {
  return name.startsWith('aurelia_') ? name.slice('aurelia_'.length).replaceAll('_', '-') : name;
}

function lookup(operations: readonly AureliaToolOperation[], command: string): AureliaToolOperation {
  const operation = operations.find(tool => tool.name === command || commandName(tool.name) === command);
  if (!operation) throw new Error(`Unknown command '${command}'. Use list to inspect available commands.`);
  return operation;
}

function describe(operation: AureliaToolOperation, json: boolean): string {
  const { name, description, inputSchema } = operation;
  const schema = z.toJSONSchema(inputSchema, { target: 'draft-7' });
  if (json) return JSON.stringify({ name, description, inputSchema: schema }, null, 2);
  return [
    `${commandName(name)} (${name}): ${description}`,
    'Input: --input <JSON object> or --input - for stdin. Required fields marked *.',
    ...Object.entries(schema.properties ?? {}).map(([key, field]) =>
      `  ${key}${schema.required?.includes(key) ? '*' : ''}: ${typeof field === 'object' ? field.description ?? '' : ''}`),
    'Use --help --json for exact nested fields and enum values.',
  ].join('\n');
}

/** One managed adapter per process. Line mode is sequential so a client can
 * follow a cursor in the same session, just as on a stdio connection. */
async function runLines(operations: readonly AureliaToolOperation[], cwd: string): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let result: unknown;
    try {
      const { name, arguments: args } = lineRequest.parse(JSON.parse(line));
      normalizeInvocationPaths(args, cwd);
      result = (await lookup(operations, name).invoke(args)).structuredContent;
    } catch (error) {
      result = { error: serializeInvokeError(error) };
      process.exitCode = 1;
    }
    if (!process.stdout.write(JSON.stringify(result) + '\n')) await once(process.stdout, 'drain');
  }
}

export async function runAureliaCli(args: readonly string[], defaultMode: OutputMode, cwd: string): Promise<void> {
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  try {
    const operations = aureliaToolOperations(adapter);
    const command = args[0];
    if (!command || command === '--help' || command === '-h') {
      process.stdout.write(usage() + '\n');
    } else if (command === 'list') {
      const menu = operations.map(({ name, description }) => ({ name, command: commandName(name), description }));
      if (args.slice(1).some(arg => arg !== '--json' && arg !== '--text')) throw new Error('Use list [--json | --text].');
      process.stdout.write((args.includes('--json') ? JSON.stringify(menu, null, 2)
        : menu.map(row => row.command + ': ' + row.description).join('\n')) + '\n');
    } else if (command === '--jsonl' && args.length === 1) {
      await runLines(operations, cwd);
    } else {
      const operation = lookup(operations, command);
      if (args.includes('--help') || args.includes('-h')) {
        process.stdout.write(describe(operation, args.includes('--json')) + '\n');
        return;
      }
      const { input, outputMode } = parseInvocation(args, defaultMode);
      normalizeInvocationPaths(input, cwd);
      const result = await operation.invoke(input);
      const output = outputMode === 'text'
        ? result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
        : JSON.stringify(result.structuredContent, null, 2);
      process.stdout.write(output + '\n');
    }
  } finally {
    await adapter.dispose();
  }
}

export function printCliFailure(error: unknown): void {
  process.stderr.write(JSON.stringify({ error: serializeInvokeError(error) }, null, 2) + '\n');
  process.exitCode = 1;
}

type OutputMode = 'json' | 'text';

function parseInvocation(args: readonly string[], defaultMode: OutputMode): {
  command: string;
  input: Record<string, unknown>;
  outputMode: OutputMode;
} {
  const [rawCommand, ...rest] = args;
  if (rawCommand == null || rawCommand === '--help' || rawCommand === '-h') {
    throw new Error(usage());
  }
  const command = commandName(rawCommand);
  const input = Object.create(null) as Record<string, unknown>;
  let outputMode = defaultMode;
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];
    if (key == null) {
      continue;
    }
    if (key === '-' || looksLikeJsonObject(key)) {
      Object.assign(input, parseJsonInput(key));
      continue;
    }
    if (key === '--text' || key === '--json') {
      outputMode = key === '--text' ? 'text' : 'json';
      continue;
    }
    if (key === '--output') {
      outputMode = parseOutputMode(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--input') {
      const raw = requireValue(rest, index, key);
      Object.assign(input, parseJsonInput(raw));
      index += 1;
      continue;
    }
    if (key === '--workspaceRoot') {
      workspaceFlagTarget(command, input).workspaceRoot = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--projectKey') {
      input.projectKey = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--includeDeclaration') {
      const option = readBooleanOption(rest, index, key);
      input.includeDeclaration = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--newName' || key === '--routerComparison' || key === '--templateAnalysisBreadth'
      || key === '--view' || key === '--compareTo' || key === '--kind' || key === '--status'
      || key === '--owner' || key === '--rowId' || key === '--siteId') {
      input[key.slice(2)] = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--source.filePath' || key === '--source.offset') {
      const raw = requireValue(rest, index, key);
      input.source = {
        ...(typeof input.source === 'object' && input.source != null ? input.source : {}),
        [key.slice('--source.'.length)]: key === '--source.offset' ? parseNonNegativeInteger(raw, key) : raw,
      };
      index += 1;
      continue;
    }
    if (key === '--projectRootHint') {
      addStringListValue(
        workspaceFlagTarget(command, input),
        'projectRootHints',
        requireValue(rest, index, key),
      );
      index += 1;
      continue;
    }
    if (key === '--excludedWorkspaceRoot') {
      addStringListValue(
        workspaceFlagTarget(command, input),
        'excludedWorkspaceRoots',
        requireValue(rest, index, key),
      );
      index += 1;
      continue;
    }
    if (key === '--sourceFile') {
      input.sourceFile = { filePath: requireValue(rest, index, key) };
      index += 1;
      continue;
    }
    if (key === '--sourceFilePath') {
      const value = requireValue(rest, index, key);
      if (command === 'project-configurations') {
        addStringListValue(input, 'sourceFilePaths', value);
      } else {
        input.sourceFilePath = value;
      }
      index += 1;
      continue;
    }
    if (key === '--query') {
      input.query = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--patternId') {
      input.patternId = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--documentPath') {
      input.documentPath = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--documentPathPrefix') {
      input.documentPathPrefix = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--sectionAnchor') {
      input.sectionAnchor = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--maxChars') {
      input.maxChars = parsePositiveInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--queryKind') {
      input.queryKind = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--frameworkCapability') {
      input.frameworkCapability = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--resourceIdentityKey') {
      input.resourceIdentityKey = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--templateResourceScopeIdentityKey') {
      input.templateResourceScopeIdentityKey = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--group') {
      input.group = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--includeKernelBreakdowns') {
      const option = readBooleanOption(rest, index, key);
      input.includeKernelBreakdowns = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--includeDetailDensity') {
      const option = readBooleanOption(rest, index, key);
      input.includeDetailDensity = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--includeQueryClaimRows') {
      const option = readBooleanOption(rest, index, key);
      input.includeQueryClaimRows = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--includeAppProfile') {
      const option = readBooleanOption(rest, index, key);
      input.includeAppProfile = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--includeAppQueryClaimProfiles') {
      const option = readBooleanOption(rest, index, key);
      input.includeAppQueryClaimProfiles = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--typeSystemDependencyCacheClearPolicy') {
      input.typeSystemDependencyCacheClearPolicy = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--analysisDepth') {
      input.analysisDepth = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--applicationEntrypointPolicy') {
      input.applicationEntrypointPolicy = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--includeAuthoringTemplates') {
      const option = readBooleanOption(rest, index, key);
      input.includeAuthoringTemplates = option.value;
      index = option.nextIndex;
      continue;
    }
    if (key === '--authoringTemplateSourceFile') {
      addStringListValue(input, 'authoringTemplateSourceFiles', requireValue(rest, index, key));
      index += 1;
      continue;
    }
    if (key === '--authoringTemplateLimit') {
      input.authoringTemplateLimit = parseNonNegativeInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--detail') {
      input.detail = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--diagnosticProjection') {
      input.diagnosticProjection = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--continuationIntent' || key === '--continuationIntents') {
      addStringListValues(input, 'continuationIntents', requireValue(rest, index, key));
      index += 1;
      continue;
    }
    if (key === '--appRetention') {
      input.appRetention = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--pageSize' || key === '--page.size') {
      input.page = {
        ...(typeof input.page === 'object' && input.page != null ? input.page : {}),
        size: parseNonNegativeInteger(requireValue(rest, index, key), key),
      };
      index += 1;
      continue;
    }
    if (key === '--pageCursor' || key === '--page.cursor') {
      input.page = {
        ...(typeof input.page === 'object' && input.page != null ? input.page : {}),
        cursor: requireValue(rest, index, key),
      };
      index += 1;
      continue;
    }
    if (key === '--projectPageSize' || key === '--projectPage.size') {
      input.projectPage = {
        ...(typeof input.projectPage === 'object' && input.projectPage != null ? input.projectPage : {}),
        size: parseNonNegativeInteger(requireValue(rest, index, key), key),
      };
      index += 1;
      continue;
    }
    if (key === '--projectPageCursor' || key === '--projectPage.cursor') {
      input.projectPage = {
        ...(typeof input.projectPage === 'object' && input.projectPage != null ? input.projectPage : {}),
        cursor: requireValue(rest, index, key),
      };
      index += 1;
      continue;
    }
    if (key === '--rowPageSize') {
      input.rowPageSize = parseNonNegativeInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--rowLimit') {
      input.rowLimit = parseNonNegativeInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--diagnosticPageSize') {
      input.diagnosticPageSize = parsePositiveInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--analysisLimitationPageSize') {
      input.analysisLimitationPageSize = parseNonNegativeInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--openSeamPageSize') {
      input.openSeamPageSize = parsePositiveInteger(requireValue(rest, index, key), key);
      index += 1;
      continue;
    }
    if (key === '--openSeamKindKey') {
      input.openSeamKindKey = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--openSeamReasonKind') {
      input.openSeamReasonKind = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--sourceRole') {
      input.sourceRole = requireValue(rest, index, key);
      index += 1;
      continue;
    }
    if (key === '--cursor') {
      input.cursor = parseCursor(requireValue(rest, index, key));
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument '${key}'. ${usage()}`);
  }
  validateInvocationInput(command, input);
  return { command, input, outputMode };
}

function parseOutputMode(value: string, key: string): OutputMode {
  if (value === 'json' || value === 'text') {
    return value;
  }
  throw new Error(`${key} expects json or text.`);
}

function validateInvocationInput(command: string, input: Record<string, unknown>): void {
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

function normalizeInvocationPaths(input: Record<string, unknown>, cwd: string): void {
  if (typeof input.workspaceRoot === 'string') {
    input.workspaceRoot = path.resolve(cwd, input.workspaceRoot);
  }
  if (
    input.workspace != null
    && typeof input.workspace === 'object'
    && !Array.isArray(input.workspace)
    && typeof (input.workspace as Record<string, unknown>).workspaceRoot === 'string'
  ) {
    const workspace = input.workspace as Record<string, unknown>;
    workspace.workspaceRoot = path.resolve(cwd, workspace.workspaceRoot as string);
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

function readBooleanOption(
  args: readonly string[],
  index: number,
  key: string,
): { value: boolean; nextIndex: number } {
  const value = args[index + 1];
  if (value == null || value.startsWith('--')) {
    return { value: true, nextIndex: index };
  }
  return { value: parseBoolean(value, key), nextIndex: index + 1 };
}

function usage(): string {
  return [
    'Usage: au-query <command> [--workspaceRoot <path>] [options]',
    'Use list for the operation menu, or <command> --help for its input schema.',
    'Public tool names such as aurelia_app_query and aurelia_app_diagnostics are accepted as aliases.',
    'For framework versions, use project-configurations --view framework --projectKey <key from workspace-overview --projectPageSize 10> [--compareTo <target>].',
    `For router migration, use project-configurations --view router-migration --projectKey <key> --compareTo ${LATEST_ROUTER_MIGRATION_TARGET}. Filters: --kind, --status, --owner, --source.filePath, --source.offset, --rowId, --siteId.`,
    'Use --text for the same text as MCP, --json for structured content, --input - to read a JSON object from stdin.',
    'Use --jsonl for a retained session: one {"name":"…","arguments":{…}} per line, one structured response per line.',
    'Use --input <json> or a positional JSON object for full adapter input, plus common flags such as --query, --patternId, --documentPath, --documentPathPrefix, --sectionAnchor, --maxChars, --projectKey, --view, --projectRootHint, --excludedWorkspaceRoot, --analysisDepth, --applicationEntrypointPolicy, --includeAuthoringTemplates [true|false], --includeKernelBreakdowns [true|false], --includeDetailDensity [true|false], --includeQueryClaimRows [true|false], --includeAppProfile [true|false], --includeAppQueryClaimProfiles [true|false], --typeSystemDependencyCacheClearPolicy, --group, --queryKind, --newName, --includeDeclaration [true|false], --routerComparison, --templateAnalysisBreadth, --frameworkCapability, --resourceIdentityKey, --templateResourceScopeIdentityKey, --sourceFile, --sourceFilePath (repeat for project-configurations), --cursor file:line:character[:offset], --diagnosticProjection, --analysisLimitationPageSize, --openSeamPageSize, --openSeamKindKey, --openSeamReasonKind, --sourceRole, --continuationIntent, --appRetention, --pageSize/--page.size, --pageCursor/--page.cursor, --projectPageSize/--projectPage.size, --projectPageCursor/--projectPage.cursor, --rowPageSize, and --rowLimit.',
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

function parsePositiveInteger(value: string, key: string): number {
  const parsed = /^\d+$/.test(value) ? Number.parseInt(value, 10) : Number.NaN;
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }
  throw new Error(`${key} expects a positive integer.`);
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
          return 'detail: unsupported projection detail; use compact or handles.';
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
