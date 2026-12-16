import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { releaseArchive } from '../scripts/probe-install.mjs';

test('release probes never choose an archive by age or silently switch after pack', () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'au release candidate ')));
  const version = '0.4.0';
  const archive = path.join(dir, `aurelia-ls-mcp-${version}.tgz`);
  const stale = path.join(dir, 'aurelia-ls-mcp-0.4.0-dev.0.tgz');
  const selection = { AURELIA_MCP_RELEASE_DIR: dir, AURELIA_MCP_RELEASE_VERSION: version };
  try {
    writeFileSync(stale, 'not this one');
    expect(() => releaseArchive(undefined, selection)).toThrow(/0\.4\.0\.tgz/);
    writeFileSync(archive, 'candidate');
    utimesSync(archive, 1, 1);
    const selected = releaseArchive(undefined, selection);
    expect(selected.file).toBe(archive);
    expect(selected.specifier).toBe('file:' + archive.split(path.sep).join('/'));
    expect(releaseArchive(stale, selection).file).toBe(stale);

    const pin = {
      AURELIA_MCP_PROBE_TARBALL: archive,
      AURELIA_MCP_PROBE_SHA256: createHash('sha256').update('candidate').digest('hex'),
    };
    expect(releaseArchive(undefined, pin).file).toBe(archive);
    expect(() => releaseArchive(undefined, { ...pin, AURELIA_MCP_PROBE_SHA256: '' })).toThrow(/SHA-256/);
    expect(() => releaseArchive(undefined, { ...pin, AURELIA_MCP_PROBE_TARBALL: '' })).toThrow(/archive/);
    writeFileSync(archive, 'different');
    expect(() => releaseArchive(undefined, pin)).toThrow(/SHA-256/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
