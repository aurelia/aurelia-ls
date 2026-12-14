// Adapt a verified VSIX artifact manifest + private installation to the
// protocol probes. Installation and installer qualification are separate.
import path from 'node:path';
import { read } from './install.mjs';

const [file, archive, installed, version] = process.argv.slice(2);
const { repository, artifact, identity, entries } = read(file);
console.log(JSON.stringify({
  rev: repository.before.head,
  version,
  artifactPath: path.resolve(archive),
  extension: path.resolve(installed),
  inspection: { identity, entries, artifactSha256: artifact.sha256 },
}, null, 2));
