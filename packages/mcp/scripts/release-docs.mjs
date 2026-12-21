import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from '../../../scripts/is-cli-entry.mjs';
import { referenceTree, verifyCorpus } from '../../../scripts/release-hosts/corpus.mjs';

const defaultPin = fileURLToPath(new URL('../docs-source.json', import.meta.url));
const defaultRoot = fileURLToPath(new URL('../../../aurelia/docs/user-docs', import.meta.url));

export function readDocsPin(file = defaultPin) {
  const pin = JSON.parse(readFileSync(file, 'utf8'));
  assert.match(pin.sourceRevision, /^[0-9a-f]{40}$/u, 'Expected a full docs commit ID');
  assert.match(pin.sha256, /^[0-9a-f]{64}$/u, 'Expected the reviewed corpus SHA-256');
  for (const key of ['documentPath', 'sectionAnchor', 'contains']) {
    assert(typeof pin.sample?.[key] === 'string' && pin.sample[key].trim(), 'Missing docs sample ' + key);
  }
  return pin;
}

export function checkDocsPin(manifest, pin) {
  assert.equal(manifest.source.sourceRevision, pin.sourceRevision, 'Wrong docs commit');
  assert.equal(manifest.snapshot.sha256, pin.sha256, 'Wrong docs corpus SHA-256');
  assert(manifest.files.some(file => file.relativePath === pin.sample.documentPath), 'Missing docs sample page');
}

// Read the reviewed Git objects, not a possibly dirty checkout or its CRLF
// conversion. One binary batch handles both text and images, including duplicates.
function readBlobs(repository, blobs, gitOptions) {
  const ids = Object.values(blobs);
  const bytes = execFileSync('git', ['-C', repository, 'cat-file', '--batch'], {
    ...gitOptions, input: ids.join('\n') + '\n', maxBuffer: 128 * 1024 * 1024,
  });
  const files = new Map();
  let at = 0;
  for (const [file, id] of Object.entries(blobs)) {
    const newline = bytes.indexOf(10, at);
    const [oid, kind, size] = bytes.toString('ascii', at, newline).split(' ');
    assert(newline >= at && oid === id && kind === 'blob' && /^\d+$/u.test(size), 'Invalid docs blob: ' + file);
    const end = newline + 1 + Number(size);
    assert.equal(bytes[end], 10, 'Incomplete docs blob: ' + file);
    files.set(file, bytes.subarray(newline + 1, end));
    at = end + 1;
  }
  assert.equal(at, bytes.length, 'Unexpected docs batch data');
  return files;
}

export async function writeReleaseDocs({ outputRootDir, generatedAt, pin, revision = pin?.sourceRevision,
  sourceRoot = process.env.AURELIA_DOCS_USER_DOCS_ROOT ?? defaultRoot }) {
  assert.match(revision, /^[0-9a-f]{40}$/u, 'Expected a full docs commit ID');
  if (process.env.AURELIA_DOCS_SOURCE_REVISION !== undefined) {
    assert.equal(process.env.AURELIA_DOCS_SOURCE_REVISION, revision,
      'AURELIA_DOCS_SOURCE_REVISION cannot override the docs pin');
  }
  const docsRoot = path.resolve(sourceRoot);
  const repository = path.resolve(docsRoot, '../..');
  assert.equal(docsRoot, path.join(repository, 'docs/user-docs'), 'Expected <Aurelia checkout>/docs/user-docs');
  const gitOptions = { windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' } };
  const kind = execFileSync('git', ['-C', repository, 'cat-file', '-t', revision], gitOptions);
  assert.equal(kind.toString().trim(), 'commit', 'Docs source must be a Git commit');
  const tree = referenceTree(repository, revision);
  const sourceFiles = readBlobs(repository, tree.blobs, gitOptions);
  const { createAureliaUserDocsSnapshot } = await import('../../patterns/out/corpus/docs-snapshot.js');
  const manifest = createAureliaUserDocsSnapshot({ sourceFiles, outputRootDir, sourceRevision: revision, generatedAt });
  verifyCorpus(outputRootDir, tree);
  if (pin) {
    checkDocsPin(manifest, pin);
    const { documentPath, sectionAnchor, contains } = pin.sample;
    assert(sourceFiles.get(documentPath).includes(contains), 'Missing reviewed docs sample text');
    // A real sentence elsewhere in this file, in a hidden guide, or
    // after the excerpt limit cannot attest the installed reader.
    const { fetchMcpDocs, readMcpDocsCorpus } = await import('../out/docs-runtime.js');
    const corpus = readMcpDocsCorpus(path.join(outputRootDir, manifest.snapshot.rootRelativePath));
    const { sections } = fetchMcpDocs(corpus, { documentPath, sectionAnchor, maxChars: 4000 });
    const section = sections.find(row => row.sectionAnchor === sectionAnchor);
    assert(section && [section.prose, ...section.codeFences.map(fence => fence.code)].some(text => text.includes(contains)),
      'Reviewed sample must be visible in the exact section excerpt');
  }
  return { docsRoot, manifest };
}

// Inspect a candidate commit; the report never writes or approves the release pin.
if (isCliEntry(import.meta)) {
  const outputRootDir = mkdtempSync(path.join(tmpdir(), 'au-docs-review-'));
  try {
    const { manifest: { source, snapshot } } = await writeReleaseDocs({ outputRootDir, revision: process.argv[2] });
    console.log(JSON.stringify({ sourceRevision: source.sourceRevision, ...snapshot }, null, 2));
  } finally {
    rmSync(outputRootDir, { recursive: true, force: true });
  }
}
