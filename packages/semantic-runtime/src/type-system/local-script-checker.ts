import path from 'node:path';
import ts from 'typescript';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { isParameterProperty } from '../evaluation/ts-syntax.js';
import { checkerLocalSymbol, checkerSymbolValueType } from './checker-node-helpers.js';

export interface Snapshot {
  readonly path: string;
  readonly text: string;
}

const localImport = /^\.{1,2}[\\/]/;

export function localScripts(scripts: readonly Snapshot[]) {
  const byName = new Map<string, ts.SourceFile>();
  const fileKey = (name: string) => path.normalize(name);
  for (const script of scripts) {
    if (!path.isAbsolute(script.path) || !/\.[jt]s$/.test(script.path)) continue;
    const key = fileKey(script.path);
    if (byName.has(key)) return null;
    const file: ts.SourceFile & { readonly parseDiagnostics?: readonly ts.Diagnostic[] } =
      ts.createSourceFile(key, script.text, ts.ScriptTarget.Latest, true);
    // Error recovery can invent a complete-looking decorator or leave
    // an unterminated type on an otherwise identifiable field.
    if (file.parseDiagnostics?.length !== 0) return null;
    byName.set(key, file);
  }
  return byName;
}

/** No ts.sys, plugins, workspace resolution or evaluation. Input text is
 * the complete universe for this deliberately tentative local reading. */
export function localChecker(byName: ReadonlyMap<string, ts.SourceFile>, root: ts.SourceFile, supplied: readonly Snapshot[]) {
  const fileKey = (name: string) => path.normalize(name);
  const options = { noLib: true, noEmit: true, types: [], allowJs: true, strict: true,
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host: ts.CompilerHost = {
    getSourceFile: name => byName.get(fileKey(name)), getDefaultLibFileName: () => '',
    readFile: name => byName.get(fileKey(name))?.text, fileExists: name => byName.has(fileKey(name)),
    getCurrentDirectory: () => path.dirname(root.fileName), useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: name => name, getNewLine: () => '\n', writeFile: () => {},
    resolveModuleNames: (names, from) => names.map(name => {
      if (!localImport.test(name)) return undefined;
      const base = path.resolve(path.dirname(from), name);
      // A .js spelling can point at a TS source. Do not select between competing supplied declarations.
      const stem = base.endsWith('.js') ? base.slice(0, -3) : base;
      const candidates = [base, stem + '.ts', stem + '.d.ts', stem + '.js'];
      // Unsupported JSX files and case variants may veto a guess but
      // never authorize one. This is not the application's resolver.
      const rivals = new Set([...candidates, stem + '.tsx', stem + '.jsx'].map(f => f.toLowerCase()));
      if (supplied.filter(f => rivals.has(fileKey(f.path).toLowerCase())).length !== 1) return undefined;
      const selected = candidates.find(f => byName.has(f));
      return selected ? { resolvedFileName: selected } : undefined;
    }),
  };
  const program = ts.createProgram([root.fileName], options, host);
  if (program.getSyntacticDiagnostics().length) return null;
  // Only return queries over this Program's own syntax. Its types must
  // never be projected into an application's checker or retained there.
  const checker = program.getTypeChecker();
  return {
    // Erased imports cannot establish a runtime dependency.
    dependencyDeclarations(names: readonly ts.Identifier[]) {
      const declared = new Set<ts.Declaration>();
      for (const name of names) {
        const symbol = checkerLocalSymbol(checker, name);
        if (!symbol) return null;
        const declaration = resolveValueAlias(checker, symbol)?.valueDeclaration;
        if (declaration) declared.add(declaration);
      }
      return declared;
    },
    member: (owner: ts.Identifier, steps: readonly string[], collection?: readonly string[]) =>
      readMember(checker, owner, steps, collection),
  };
}

/** A repeat item is useful only when its collection has an explicit array
 * element type. This host deliberately has no library or project context. */
function readMember(
  checker: ts.TypeChecker,
  owner: ts.Identifier,
  steps: readonly string[],
  collection?: readonly string[],
) {
  const root = checker.getTypeAtLocation(owner);
  const trace = (from: ts.Type, path: readonly string[]) => {
    let type = from;
    let declaration: ts.Declaration | undefined;
    for (const step of path) {
      if (type.isUnionOrIntersection()) return null;
      const symbol = type.getProperty(step);
      if (!symbol || symbol.declarations?.length !== 1) return null;
      declaration = symbol.valueDeclaration;
      if (!declaration || ts.canHaveModifiers(declaration)
        && ts.getModifiers(declaration)?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword
          || m.kind === ts.SyntaxKind.ProtectedKeyword || m.kind === ts.SyntaxKind.StaticKeyword)) return null;
      const member = checkerSymbolValueType(checker, symbol);
      if (!member) return null;
      type = member;
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never | ts.TypeFlags.TypeParameter)) return null;
    }
    return declaration && { declaration, type };
  };
  let current = root;
  if (collection) {
    const source = trace(root, collection);
    const decl = source?.declaration;
    if (!decl || !(ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl)
      || ts.isGetAccessorDeclaration(decl) || ts.isParameter(decl) && isParameterProperty(decl))
      || !decl.type || ('questionToken' in decl && decl.questionToken)) return null;
    const array = ts.isTypeOperatorNode(decl.type) && decl.type.operator === ts.SyntaxKind.ReadonlyKeyword
      ? decl.type.type
      : decl.type;
    if (!ts.isArrayTypeNode(array)) return null;
    current = checker.getTypeFromTypeNode(array.elementType);
    if (current.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return null;
  }
  const result = trace(current, steps);
  if (!result || !(ts.isPropertyDeclaration(result.declaration) || ts.isPropertySignature(result.declaration)
    || (ts.isParameter(result.declaration) && isParameterProperty(result.declaration))
    || ts.isGetAccessorDeclaration(result.declaration) || ts.isPropertyAssignment(result.declaration))
    || !ts.isIdentifier(result.declaration.name)) return null;
  const type = checker.typeToString(result.type);
  if (!type || type === '{}' || /\b(?:any|unknown)\b/.test(type)) return null;
  return { name: result.declaration.name, type };
}
