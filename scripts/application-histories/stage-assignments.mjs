import { copyFileSync, cpSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const seed = fileURLToPath(new URL('../../fixtures/projects-and-milestones/', import.meta.url));
const conventions = new URL(
  '../../packages/semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app/vite.config.ts',
  import.meta.url,
);

/** Stage a convention-based analyzer input in an empty scratch directory owned by the caller. */
export function stageAssignments(root) {
  if (readdirSync(root).length) throw new Error('Expected an empty assignment workspace');
  const config = JSON.parse(readFileSync(path.join(seed, 'tsconfig.json'), 'utf8'));
  // Relocating the app must not silently change which Aurelia declarations it sees.
  const paths = config.compilerOptions.paths;
  for (const [name, targets] of Object.entries(paths)) {
    paths[name] = targets.map(target => realpathSync(path.resolve(seed, target)).replaceAll('\\', '/'));
  }
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify(config));
  for (const file of ['index.html', 'package.json']) copyFileSync(path.join(seed, file), path.join(root, file));
  copyFileSync(conventions, path.join(root, 'vite.config.ts'));
  cpSync(path.join(seed, 'src'), path.join(root, 'src'), { recursive: true });
}
