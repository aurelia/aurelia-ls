import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';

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

// Some fixtures need two distinguishable ESM/CJS file locators but
// simulate installed declarations rather than a specific build. Their
// sentinel JS must resolve without purporting to be a published bundle.
export class MetadataFrameworkHost extends NodeSemanticRuntimeProjectInputHost {
  override readFile(file: string): string | undefined {
    const name = file.replaceAll('\\', '/');
    if (name.includes('/node_modules/') && /\/index\.[cm]?js$/u.test(name)) return undefined;
    return super.readFile(file);
  }
}

export function metadataInstall() {
  return new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost());
}
