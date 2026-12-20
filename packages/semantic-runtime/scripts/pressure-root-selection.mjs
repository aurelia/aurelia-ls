import { lstatSync } from 'node:fs';
import { inputEntries, inputFiles } from './input-files.mjs';
import path from 'node:path';

export function fixtureChildRoots(rootDir, includeName = () => true) {
  return inputEntries(rootDir)
    .filter((entry) => entry.directory && includeName(entry.name) && fixtureRootHasFiles(entry.path))
    .map((entry) => entry.path)
    .sort((left, right) => path.basename(left).localeCompare(path.basename(right)));
}

export function fixtureRootHasFiles(rootDir) {
  return !inputFiles(rootDir).next().done;
}

export function parsePressureRootCliOptions(args, config) {
  args = args.flatMap(arg => /^(--root|--fixture)=/u.test(arg)
    ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
    : [arg]);
  const fixtureNames = [];
  const rootEntries = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--fixture' || arg === '--fixtures') {
      fixtureNames.push(...splitCliList(requireCliValue(args, index, arg)));
      index += 1;
      continue;
    }
    if (arg === '--root' || arg === '--roots' || arg === '--pressureRoot' || arg === '--pressureRoots') {
      rootEntries.push(...splitCliList(requireCliValue(args, index, arg)));
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log([
        `Usage: ${config.usageName} -- [--fixture <name>] [--root <path>]`,
        config.fixtureHelp,
        'Use --root for a custom fixture root or fixture collection root.',
      ].join('\n'));
      process.exit(0);
    }
    throw new Error(`Unsupported ${config.label} argument '${arg}'. Use --fixture <name> or --root <path>.`);
  }
  return {
    fixtureNames: [...new Set(fixtureNames)].sort((left, right) => left.localeCompare(right)),
    rootEntries: [...new Set(rootEntries)].sort((left, right) => left.localeCompare(right)),
  };
}

export function pressureRootsForOptions(options, config) {
  const cliRoots = [
    ...options.rootEntries.flatMap((entry) => fixtureCollectionRootsFor(resolvePressureRootEntry(entry, config), config)),
    ...options.fixtureNames.flatMap((name) => fixtureRootsForName(name, config)),
  ];
  if (options.rootEntries.length || options.fixtureNames.length) {
    return uniqueSortedPaths(cliRoots);
  }

  const raw = config.envRootNames
    .map((name) => process.env[name])
    .find((value) => value != null);
  if (raw == null) {
    const defaults = config.defaultRoots;
    if (!defaults.length || defaults.some(root => !isFixture(root))) {
      throw new Error(`Missing or empty default ${config.label} input.`);
    }
    return [...new Set(defaults.map(root => path.resolve(root)))];
  }
  return uniqueSortedPaths(splitCliList(raw, path.delimiter)
    .flatMap((entry) => fixtureCollectionRootsFor(resolvePressureRootEntry(entry, config), config)));
}

function requireCliValue(args, index, key) {
  const value = args[index + 1];
  if (value == null || value.startsWith('--')) {
    throw new Error(`Missing value for ${key}.`);
  }
  return value;
}

export function splitCliList(value, separator = /[;,]/u) {
  const entries = value.split(separator).map((entry) => entry.trim());
  if (entries.some(entry => !entry || !/[^;,\s]/u.test(entry))) throw new Error('Empty selection in pressure input.');
  return entries;
}

function resolvePressureRootEntry(entry, config) {
  return path.isAbsolute(entry) ? path.resolve(entry) : path.resolve(config.workspaceRoot, entry);
}

function fixtureRootsForName(name, config) {
  const leaf = name.slice(name.indexOf(':') + 1);
  if (!leaf || leaf === '.' || leaf === '..' || /[\\/:]/.test(leaf)) {
    throw new Error(`Expected a fixture name, not a path. Use --root <path>.`);
  }
  const candidates = fixtureRootCandidatesForName(name, config);
  const roots = candidates.filter(isFixture);
  if (roots.length === 0) {
    throw new Error(`No ${config.label} fixture matched '${name}'. Use ${fixtureNameHelp(config)} or --root <path>.`);
  }
  return roots;
}

function fixtureRootCandidatesForName(name, config) {
  const separatorIndex = name.indexOf(':');
  if (separatorIndex > 0) {
    const prefix = name.slice(0, separatorIndex);
    const entryName = name.slice(separatorIndex + 1);
    const collection = namedFixtureCollections(config).find((candidate) => candidate.prefix === prefix);
    return collection == null
      ? []
      : [path.join(collection.rootDir, entryName)];
  }
  return [path.join(config.pressureFixtureRoot, name)];
}

function fixtureCollectionRootsFor(root, config) {
  const collection = namedFixtureCollections(config).find((candidate) => samePath(root, candidate.rootDir));
  if (collection != null) {
    const roots = fixtureChildRoots(collection.rootDir);
    if (roots.length === 0) throw new Error(`No fixtures in ${collection.prefix} collection.`);
    return roots;
  }
  if (!isFixture(root)) throw new Error(`Missing, linked or empty ${config.label} root.`);
  return [root];
}

function isFixture(directory) {
  return lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() && fixtureRootHasFiles(directory);
}

function namedFixtureCollections(config) {
  return [
    { prefix: 'pressure', rootDir: config.pressureFixtureRoot },
    ...(config.fixtureCollections ?? []),
  ];
}

function fixtureNameHelp(config) {
  return namedFixtureCollections(config)
    .map((collection) => `${collection.prefix}:<name>`)
    .join(', ');
}

function uniqueSortedPaths(paths) {
  if (!paths.length) throw new Error('No pressure inputs selected.');
  return [...new Set(paths.map((entry) => path.resolve(entry)))]
    .sort((left, right) => left.localeCompare(right));
}

function samePath(left, right) {
  return path.resolve(left) === path.resolve(right);
}
