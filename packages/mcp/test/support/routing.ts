import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';

interface Position {
  id: string;
  file: string;
  token: string;
  start: number;
  end: number;
  position: { line: number; character: number };
}

// Test the saved readers against actual package boundaries. Neither a
// declarations-only alias nor a whole node_modules link proves the provider.
export function linkRoutingFixture<T extends { root: string; cases: Position[]; dispose(): void }>(app: T) {
  try {
    const modules = path.join(app.root, 'node_modules/@aurelia');
    mkdirSync(modules, { recursive: true });
    for (const name of ['router', 'runtime-html', 'kernel']) {
      const installed = realpathSync(path.resolve(import.meta.dirname, '../../../semantic-runtime/node_modules/@aurelia', name));
      symlinkSync(installed, path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const at = (id: string) => {
      const row = app.cases.find(entry => entry.id === id);
      if (!row) throw new Error('Missing fixture position: ' + id);
      return row;
    };
    return { ...app, at };
  } catch (error) {
    app.dispose();
    throw error;
  }
}
