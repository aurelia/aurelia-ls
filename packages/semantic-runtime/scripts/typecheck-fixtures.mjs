import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { reportFixtureSelectionErrors, selectFixturePaths } from './fixture-selection.mjs';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const workspaceRoot = path.resolve(packageRoot, '../..');
const frameworkPackageRoots = [
  path.join(workspaceRoot, 'aurelia/packages'),
  path.join(workspaceRoot, 'aurelia/packages-tooling'),
];
const defaultFixtureRootSpecs = [
  {
    root: path.join(packageRoot, 'fixtures/app-builder'),
    include: (root) => isDefaultTypecheckAppBuilderFixtureName(path.basename(root)),
  },
  {
    root: path.join(packageRoot, 'fixtures/pressure'),
    include: (root) => isDefaultTypecheckPressureFixtureName(path.basename(root)),
  },
];
const { paths, errors } = await selectFixturePaths({
  args: process.argv.slice(2),
  defaults: defaultFixtureRootSpecs,
  collect: collectTypecheckableFixtureRoots,
});
if (errors.length > 0) {
  reportFixtureSelectionErrors(errors);
} else {
  await runTypechecks(paths);
}

async function runTypechecks(fixtureRoots) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'aurelia-ls-fixture-typecheck-'));
  try {
    const pathMappings = await aureliaPackagePathMappings();
    const results = [];
    for (const root of fixtureRoots) {
      results.push(await typecheckFixture(root, pathMappings, tempRoot));
    }

    const summary = {
      ok: results.every((result) => result.ok),
      fixtureCount: results.length,
      fixtures: results,
    };
    if (!summary.ok) {
      console.error(JSON.stringify(summary, null, 2));
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(summary, null, 2));
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function collectTypecheckableFixtureRoots(root, discovered, include = () => true) {
  const hasTsconfig = await fileExists(path.join(root, 'tsconfig.json'));
  const hasPackageTypecheck = await fileExists(path.join(root, 'package.json'))
    && hasTsconfig;
  const hasSourceOnlyTypecheck = (hasTsconfig || await fileExists(path.join(root, 'semantic-fixture.json')))
    && (await collectTypeScriptFixtureSourceFiles(root)).length > 0;
  if (!hasPackageTypecheck && !hasSourceOnlyTypecheck) {
    for (const entry of await readdirIfExists(root)) {
      if (entry.isDirectory()) {
        await collectTypecheckableFixtureRoots(path.join(root, entry.name), discovered, include);
      }
    }
    return;
  }
  if (!include(root)) {
    return;
  }
  discovered.push(root);
}

async function aureliaPackagePathMappings() {
  const mappings = {};
  for (const packageRoot of frameworkPackageRoots) {
    const entries = await readdir(packageRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const packageJsonPath = path.join(packageRoot, entry.name, 'package.json');
      const packageJson = await readJsonIfExists(packageJsonPath);
      if (packageJson == null || typeof packageJson.name !== 'string') {
        continue;
      }
      const typesPath = path.join(packageRoot, entry.name, 'dist/types/index.d.ts');
      if (!await fileExists(typesPath)) {
        continue;
      }
      mappings[packageJson.name] = [slash(typesPath)];
    }
  }
  const frameworkViteTypes = path.join(workspaceRoot, 'aurelia/node_modules/vite/dist/node/index.d.ts');
  if (await fileExists(frameworkViteTypes)) {
    // Tooling declarations and fixture configs must share one Vite type universe across major versions.
    mappings.vite = [slash(frameworkViteTypes)];
  }
  return mappings;
}

async function typecheckFixture(root, pathMappings, tempRoot) {
  const packageJson = await readJsonIfExists(path.join(root, 'package.json'));
  const tsconfigPath = path.join(root, 'tsconfig.json');
  if (packageJson == null || !await fileExists(tsconfigPath)) {
    const sourceFiles = await collectTypeScriptFixtureSourceFiles(root);
    if (sourceFiles.length > 0) {
      return typecheckSourceOnlyFixture(root, sourceFiles, pathMappings, tempRoot);
    }
    return {
      fixture: slash(path.relative(workspaceRoot, root)),
      ok: false,
      reason: 'missing-package-or-tsconfig',
    };
  }

  // Extending a fixture from a temporary tsconfig can select the temp directory's
  // implicit **/* (including another fixture's HTML shim) instead of the app.
  const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  const diagnostics = config.error
    ? [formatDiagnostic(config.error)]
    : readTypecheckDiagnostics(root, config.config, pathMappings, tsconfigPath);

  return {
    fixture: slash(path.relative(workspaceRoot, root)),
    ok: diagnostics.length === 0,
    dependencies: Object.keys(packageJson.dependencies ?? {}).sort(),
    diagnostics,
  };
}

async function typecheckSourceOnlyFixture(root, sourceFiles, pathMappings, tempRoot) {
  const templateModulePath = path.join(tempRoot, 'fixture-template-modules.d.ts');
  await writeFile(templateModulePath, [
    "declare module '*.html' {",
    '  const template: string;',
    '  export default template;',
    '}',
    '',
  ].join('\n'));
  const diagnostics = readTypecheckDiagnostics(root, {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      strict: true,
      skipLibCheck: true,
      allowArbitraryExtensions: true,
    },
    files: [...sourceFiles, templateModulePath].map(slash),
  }, pathMappings);

  return {
    fixture: slash(path.relative(workspaceRoot, root)),
    ok: diagnostics.length === 0,
    dependencies: [],
    sourceOnly: true,
    diagnostics,
  };
}

function readTypecheckDiagnostics(root, config, pathMappings, configPath) {
  const parsed = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    root,
    { ignoreDeprecations: '6.0', noEmit: true },
    configPath,
  );
  if (parsed.fileNames.length === 0 && parsed.errors.length === 0) {
    return ['No TypeScript inputs selected. For solution configurations, select the referenced projects directly.'];
  }
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, paths: { ...pathMappings, ...parsed.options.paths } },
    projectReferences: parsed.projectReferences,
  });
  return [...parsed.errors, ...ts.getPreEmitDiagnostics(program)].map(formatDiagnostic);
}

function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (diagnostic.file != null && diagnostic.start != null) {
    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    const fileName = slash(path.relative(workspaceRoot, diagnostic.file.fileName));
    return `${fileName}(${position.line + 1},${position.character + 1}): TS${diagnostic.code}: ${message}`;
  }
  return `TS${diagnostic.code}: ${message}`;
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function readdirIfExists(dirPath) {
  try {
    return await readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

async function fileExists(filePath) {
  try {
    await readFile(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function collectTypeScriptFixtureSourceFiles(root) {
  const srcRoot = path.join(root, 'src');
  const files = [];
  await collectTypeScriptFiles(srcRoot, files);
  return files.sort();
}

async function collectTypeScriptFiles(root, files) {
  for (const entry of await readdirIfExists(root)) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await collectTypeScriptFiles(entryPath, files);
      continue;
    }
    if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(entryPath);
    }
  }
}

function slash(value) {
  return value.replaceAll(path.sep, '/');
}

function isDefaultTypecheckPressureFixtureName(fileName) {
  return fileName.startsWith('app-pattern-')
    || fileName.startsWith('app-builder-');
}

function isDefaultTypecheckAppBuilderFixtureName(fileName) {
  return fileName.length > 0;
}
