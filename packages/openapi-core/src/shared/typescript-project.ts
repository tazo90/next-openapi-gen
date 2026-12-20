import path from "path";

import type * as ts from "typescript";

import { logger } from "./logger.js";
import { createNativeTypeScriptAdapter } from "./native-typescript-adapter.js";
import { findTypeScriptConfigFile } from "./tsconfig-file.js";
import type { Diagnostic } from "./types.js";
import type { TypeScriptCompilerAdapter } from "./typescript-adapter.js";
import {
  getBestEffortScriptTarget,
  getTypeScriptUnavailableMessage,
  isTypeScriptUnavailableError,
  resolveTypeScriptRuntime,
  TypeScriptUnavailableError,
  type TypeScriptRuntime,
} from "./typescript-runtime.js";

export type TypeScriptCompilerHostFactory = (
  ts: TypeScriptRuntime,
  compilerOptions: ts.CompilerOptions,
) => ts.CompilerHost;

type TypeScriptProject = {
  ts: TypeScriptRuntime;
  typescriptPath: string;
  typescriptVersion: string;
  program: ts.Program;
  checker: ts.TypeChecker;
  compilerOptions: ts.CompilerOptions;
  host: ts.CompilerHost;
};

export type TypeScriptProjectOptions = {
  createCompilerHost?: TypeScriptCompilerHostFactory | undefined;
};

function createDefaultCompilerHost(
  ts: TypeScriptRuntime,
  compilerOptions: ts.CompilerOptions,
): ts.CompilerHost {
  return ts.createCompilerHost(compilerOptions, true);
}

const projectCache = new Map<string, TypeScriptProject>();
const adapterCache = new Map<string, TypeScriptCompilerAdapter>();
const warnedUnavailableTypeScriptFeatures = new Set<string>();

export function getTypeScriptAdapter(filePath: string): TypeScriptCompilerAdapter {
  const runtime = resolveTypeScriptRuntime(path.resolve(filePath));
  const cachedAdapter = adapterCache.get(runtime.packagePath);
  if (cachedAdapter) {
    return cachedAdapter;
  }

  if (runtime.native) {
    const nativeAdapter = createNativeTypeScriptAdapter({
      packagePath: runtime.packagePath,
      runtime: runtime.native,
      version: runtime.version,
    });
    adapterCache.set(runtime.packagePath, nativeAdapter);
    return nativeAdapter;
  }

  if (!runtime.ts) {
    throw new TypeScriptUnavailableError(runtime);
  }

  const classicAdapter = createClassicTypeScriptAdapter(runtime.packagePath, runtime.version);
  adapterCache.set(runtime.packagePath, classicAdapter);
  return classicAdapter;
}

/**
 * Returns an error diagnostic when the TypeScript package that `projectDir`
 * resolves cannot provide checker features. Generation still finishes, but
 * response inference and checker-backed type resolution are skipped, so the
 * document silently loses schemas. Reporting it as a diagnostic makes that
 * visible in the CLI output and lets `diagnostics.failOn` stop the build.
 */
export function getTypeScriptCheckerDiagnostic(projectDir: string): Diagnostic | null {
  const runtime = resolveTypeScriptRuntime(path.join(path.resolve(projectDir), "index.ts"));
  if (runtime.native || runtime.ts) {
    return null;
  }

  return {
    code: "typescript-checker-unavailable",
    severity: "error",
    message: `${getTypeScriptUnavailableMessage(runtime)} Response inference and checker-backed type resolution were skipped, so the generated document is incomplete.`,
    metadata: {
      typescriptPath: runtime.packagePath,
      typescriptVersion: runtime.version,
    },
  };
}

export function getTypeScriptProject(
  filePath: string,
  options: TypeScriptProjectOptions = {},
): TypeScriptProject {
  const absoluteFilePath = path.resolve(filePath);
  const runtime = resolveTypeScriptRuntime(absoluteFilePath);
  const ts = runtime.ts;
  if (!ts) {
    throw new TypeScriptUnavailableError(runtime);
  }

  const configPath = findTypeScriptConfigFile(absoluteFilePath);
  const cacheKey = `${runtime.packagePath}:${configPath || absoluteFilePath}`;
  const cachedProject = projectCache.get(cacheKey);
  if (cachedProject) {
    return cachedProject;
  }

  const createCompilerHost = options.createCompilerHost ?? createDefaultCompilerHost;
  const project = configPath
    ? createConfiguredProject(
        configPath,
        ts,
        runtime.packagePath,
        runtime.version,
        createCompilerHost,
      )
    : createSingleFileProject(
        absoluteFilePath,
        ts,
        runtime.packagePath,
        runtime.version,
        createCompilerHost,
      );
  projectCache.set(cacheKey, project);
  return project;
}

export function invalidateTypeScriptProject(filePath: string): void {
  try {
    getTypeScriptAdapter(filePath).invalidate(filePath);
  } catch (error) {
    if (!isTypeScriptUnavailableError(error)) {
      throw error;
    }
  }
}

export function clearTypeScriptProjectCache(): void {
  for (const adapter of adapterCache.values()) {
    adapter.clear();
  }
  adapterCache.clear();
  projectCache.clear();
}

export function resolveTypeScriptModule(importPath: string, fromFilePath: string): string | null {
  try {
    return getTypeScriptAdapter(fromFilePath).resolveModule(importPath, fromFilePath);
  } catch (error) {
    if (isTypeScriptUnavailableError(error)) {
      warnTypeScriptUnavailable("module resolution", error);
      return null;
    }

    throw error;
  }
}

export function resolveTypeScriptValueReference(
  referenceName: string,
  fromFilePath: string,
): { value?: unknown; diagnostic?: Diagnostic } {
  try {
    return getTypeScriptAdapter(fromFilePath).resolveValueReference(referenceName, fromFilePath);
  } catch (error) {
    if (isTypeScriptUnavailableError(error)) {
      warnTypeScriptUnavailable("example reference resolution", error);
      return {
        diagnostic: {
          code: "example-reference-unresolved",
          severity: "warning",
          message: `Could not resolve example reference "${referenceName}" because TypeScript checker features are unavailable: ${error.message}`,
          filePath: path.resolve(fromFilePath),
        },
      };
    }

    throw error;
  }
}

function createClassicTypeScriptAdapter(
  packagePath: string,
  version: string,
): TypeScriptCompilerAdapter {
  return {
    kind: "classic",
    packagePath,
    version,
    clear() {
      projectCache.clear();
    },
    inferResponsesForExports() {
      throw new Error(
        "Classic response inference is implemented by typescript-response-inference.",
      );
    },
    invalidate(filePath) {
      invalidateClassicTypeScriptProject(filePath);
    },
    resolveModule(importPath, fromFilePath) {
      return resolveClassicTypeScriptModule(importPath, fromFilePath);
    },
    resolveTypeByName() {
      throw new Error("Classic schema fallback is implemented by SchemaProcessor.");
    },
    resolveValueReference(referenceName, fromFilePath) {
      return resolveTypeScriptValueReferenceUnchecked(referenceName, fromFilePath);
    },
  };
}

function invalidateClassicTypeScriptProject(filePath: string): void {
  const absoluteFilePath = path.resolve(filePath);
  const runtime = resolveTypeScriptRuntime(absoluteFilePath);
  if (!runtime.ts) {
    throw new TypeScriptUnavailableError(runtime);
  }

  const configPath = findTypeScriptConfigFile(absoluteFilePath);
  const cacheKey = `${runtime.packagePath}:${configPath || absoluteFilePath}`;
  const cachedProject = projectCache.get(cacheKey);
  if (!cachedProject) {
    return;
  }

  const program = cachedProject.ts.createProgram({
    rootNames: [...cachedProject.program.getRootFileNames()],
    options: cachedProject.compilerOptions,
    host: cachedProject.host,
    oldProgram: cachedProject.program,
  });
  cachedProject.program = program;
  cachedProject.checker = program.getTypeChecker();
}

function resolveClassicTypeScriptModule(importPath: string, fromFilePath: string): string | null {
  const project = getTypeScriptProject(fromFilePath);
  const resolvedModule = project.ts.resolveModuleName(
    importPath,
    path.resolve(fromFilePath),
    project.compilerOptions,
    project.host,
  ).resolvedModule;

  if (!resolvedModule?.resolvedFileName) {
    return null;
  }

  const normalizedPath = resolvedModule.resolvedFileName;
  if (normalizedPath.endsWith(".d.ts")) {
    return null;
  }

  return normalizedPath;
}

function resolveTypeScriptValueReferenceUnchecked(
  referenceName: string,
  fromFilePath: string,
): { value?: unknown; diagnostic?: Diagnostic } {
  const absoluteFilePath = path.resolve(fromFilePath);
  const project = getTypeScriptProject(absoluteFilePath);
  const ts = project.ts;
  const sourceFile = project.program.getSourceFile(absoluteFilePath);
  if (!sourceFile) {
    return {
      diagnostic: {
        code: "example-reference-unresolved",
        severity: "warning",
        message: `Could not resolve example reference "${referenceName}" because the source file was not part of the TypeScript project.`,
        filePath: absoluteFilePath,
      },
    };
  }

  const symbol = findValueSymbol(referenceName, sourceFile, project.checker, ts);
  if (!symbol) {
    return {
      diagnostic: {
        code: "example-reference-unresolved",
        severity: "warning",
        message: `Could not resolve example reference "${referenceName}". Export a serializable value or inline the example instead.`,
        filePath: absoluteFilePath,
      },
    };
  }

  const value = evaluateSymbol(symbol, project.checker, new Set<string>(), ts);
  if (typeof value === "undefined") {
    return {
      diagnostic: {
        code: "example-reference-unserializable",
        severity: "warning",
        message: `Example reference "${referenceName}" could not be reduced to a serializable value. Use an exported literal, object, array, or schema.parse(...) result instead.`,
        filePath: absoluteFilePath,
      },
    };
  }

  return { value };
}

function warnTypeScriptUnavailable(feature: string, error: TypeScriptUnavailableError): void {
  const warningKey = `${feature}:${error.packagePath}`;
  if (warnedUnavailableTypeScriptFeatures.has(warningKey)) {
    return;
  }

  warnedUnavailableTypeScriptFeatures.add(warningKey);
  logger.warn(`Skipping TypeScript ${feature}: ${error.message}`);
}

function findValueSymbol(
  referenceName: string,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): ts.Symbol | undefined {
  const symbols = checker.getSymbolsInScope(
    sourceFile,
    ts.SymbolFlags.Value | ts.SymbolFlags.Alias | ts.SymbolFlags.Variable | ts.SymbolFlags.Function,
  );
  const candidate = symbols.find((symbol) => symbol.name === referenceName);
  if (!candidate) {
    return undefined;
  }

  if (candidate.flags & ts.SymbolFlags.Alias) {
    return checker.getAliasedSymbol(candidate);
  }

  return candidate;
}

function evaluateSymbol(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  seen: Set<string>,
  ts: TypeScriptRuntime,
): unknown | undefined {
  const declaration = getResolvableDeclaration(symbol, checker, ts);
  if (!declaration) {
    return undefined;
  }

  const symbolKey = getSymbolKey(symbol, declaration);
  if (seen.has(symbolKey)) {
    return undefined;
  }

  seen.add(symbolKey);
  const result = evaluateNode(declaration, checker, seen, ts);
  seen.delete(symbolKey);
  return result;
}

function getResolvableDeclaration(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  ts: TypeScriptRuntime,
): ts.Node | undefined {
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return (
    target.valueDeclaration ||
    target.declarations?.find(
      (declaration) =>
        ts.isVariableDeclaration(declaration) ||
        ts.isBindingElement(declaration) ||
        ts.isPropertyAssignment(declaration) ||
        ts.isShorthandPropertyAssignment(declaration) ||
        ts.isFunctionDeclaration(declaration) ||
        ts.isEnumMember(declaration),
    )
  );
}

function getSymbolKey(symbol: ts.Symbol, declaration: ts.Node): string {
  return `${declaration.getSourceFile().fileName}:${declaration.pos}:${symbol.name}`;
}

function evaluateNode(
  node: ts.Node,
  checker: ts.TypeChecker,
  seen: Set<string>,
  ts: TypeScriptRuntime,
): unknown | undefined {
  if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
    return node.initializer ? evaluateNode(node.initializer, checker, seen, ts) : undefined;
  }

  if (ts.isPropertyAssignment(node)) {
    return evaluateNode(node.initializer, checker, seen, ts);
  }

  if (ts.isShorthandPropertyAssignment(node)) {
    const symbol = checker.getShorthandAssignmentValueSymbol(node);
    return symbol ? evaluateSymbol(symbol, checker, seen, ts) : undefined;
  }

  if (ts.isParenthesizedExpression(node)) {
    return evaluateNode(node.expression, checker, seen, ts);
  }

  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return evaluateNode(node.expression, checker, seen, ts);
  }

  if (ts.isNonNullExpression(node)) {
    return evaluateNode(node.expression, checker, seen, ts);
  }

  if (ts.isPrefixUnaryExpression(node)) {
    const operand = evaluateNode(node.operand, checker, seen, ts);
    if (typeof operand !== "number") {
      return undefined;
    }

    switch (node.operator) {
      case ts.SyntaxKind.MinusToken:
        return -operand;
      case ts.SyntaxKind.PlusToken:
        return operand;
      case ts.SyntaxKind.PlusPlusToken:
      case ts.SyntaxKind.MinusMinusToken:
      case ts.SyntaxKind.ExclamationToken:
      case ts.SyntaxKind.TildeToken:
        return undefined;
      default:
        return undefined;
    }
  }

  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }

  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }

  if (node.kind === ts.SyntaxKind.TrueKeyword) {
    return true;
  }

  if (node.kind === ts.SyntaxKind.FalseKeyword) {
    return false;
  }

  if (node.kind === ts.SyntaxKind.NullKeyword) {
    return null;
  }

  if (ts.isObjectLiteralExpression(node)) {
    const result: Record<string, unknown> = {};

    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spreadValue = evaluateNode(property.expression, checker, seen, ts);
        if (!isRecord(spreadValue)) {
          return undefined;
        }

        Object.assign(result, spreadValue);
        continue;
      }

      const propertyName = getPropertyName(property.name, ts);
      if (!propertyName) {
        return undefined;
      }

      const value = evaluateNode(property, checker, seen, ts);
      if (typeof value !== "undefined") {
        result[propertyName] = value;
      }
    }

    return result;
  }

  if (ts.isArrayLiteralExpression(node)) {
    const result: unknown[] = [];

    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) {
        const spreadValue = evaluateNode(element.expression, checker, seen, ts);
        if (!Array.isArray(spreadValue)) {
          return undefined;
        }

        result.push(...spreadValue);
        continue;
      }

      result.push(evaluateNode(element, checker, seen, ts));
    }

    return result;
  }

  if (ts.isIdentifier(node)) {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol ? evaluateSymbol(symbol, checker, seen, ts) : undefined;
  }

  if (ts.isCallExpression(node)) {
    if (
      ts.isPropertyAccessExpression(node.expression) &&
      ["parse", "parseAsync"].includes(node.expression.name.text)
    ) {
      return node.arguments[0] ? evaluateNode(node.arguments[0], checker, seen, ts) : undefined;
    }

    if (node.expression.getText() === "Object.freeze") {
      return node.arguments[0] ? evaluateNode(node.arguments[0], checker, seen, ts) : undefined;
    }
  }

  if (ts.isEnumMember(node)) {
    if (node.initializer) {
      return evaluateNode(node.initializer, checker, seen, ts);
    }

    return node.name.getText();
  }

  return undefined;
}

function getPropertyName(
  name: ts.PropertyName | undefined,
  ts: TypeScriptRuntime,
): string | undefined {
  if (!name) {
    return undefined;
  }

  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) {
    return name.text;
  }

  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createConfiguredProject(
  configPath: string,
  ts: TypeScriptRuntime,
  typescriptPath: string,
  typescriptVersion: string,
  createCompilerHost: TypeScriptCompilerHostFactory,
): TypeScriptProject {
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath),
  );
  const host = createCompilerHost(ts, parsedConfig.options);
  const program = ts.createProgram({
    rootNames: parsedConfig.fileNames,
    options: parsedConfig.options,
    host,
  });

  return {
    ts,
    typescriptPath,
    typescriptVersion,
    program,
    checker: program.getTypeChecker(),
    compilerOptions: parsedConfig.options,
    host,
  };
}

function createSingleFileProject(
  filePath: string,
  ts: TypeScriptRuntime,
  typescriptPath: string,
  typescriptVersion: string,
  createCompilerHost: TypeScriptCompilerHostFactory,
): TypeScriptProject {
  const compilerOptions: ts.CompilerOptions = {
    allowJs: false,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: getBestEffortScriptTarget(ts),
  };
  const host = createCompilerHost(ts, compilerOptions);
  const program = ts.createProgram({
    rootNames: [filePath],
    options: compilerOptions,
    host,
  });

  return {
    ts,
    typescriptPath,
    typescriptVersion,
    program,
    checker: program.getTypeChecker(),
    compilerOptions,
    host,
  };
}
