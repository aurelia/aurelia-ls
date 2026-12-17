import { NodeSemanticRuntimeProjectInputHost } from '../../src/kernel/project-input.js';

// Version overrides in these semantic tests model declaration-only installations.
// Do not pair a simulated manifest with a different release's real JS: that
// is a build conflict, exercised separately by the installation tests.
export class DeclarationFrameworkHost extends NodeSemanticRuntimeProjectInputHost {
  override fileExists(file: string): boolean {
    return !isImplementation(file) && super.fileExists(file);
  }

  override readFile(file: string): string | undefined {
    return isImplementation(file) ? undefined : super.readFile(file);
  }
}

function isImplementation(file: string): boolean {
  return /\/dist\/(?:esm|cjs)\/index(?:\.dev)?\.[cm]js$/u.test(file.replaceAll('\\', '/'));
}
