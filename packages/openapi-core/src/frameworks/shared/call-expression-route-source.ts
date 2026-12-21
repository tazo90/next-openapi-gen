import fs from "node:fs";
import path from "node:path";

import type { Binding, NodePath } from "@babel/traverse";
import * as t from "@babel/types";

import { measurePerformance, type GenerationPerformanceProfile } from "../../core/performance.js";
import type { CachedFileContent, SharedGenerationRuntime } from "../../core/runtime.js";
import { traverse } from "../../shared/babel-traverse.js";
import { extractJSDocFromComments } from "../../shared/jsdoc.js";
import { logger } from "../../shared/logger.js";
import { parseTypeScriptFile } from "../../shared/parse-typescript.js";
import { extractPathParameters } from "../../shared/strings.js";
import type { DataTypes, ResolvedOpenApiConfig } from "../../shared/types.js";
import type { DiscoveredRoute, FrameworkSource } from "../types.js";
import { applyHandlerInsightsToDataTypes, getFunctionLikeNode } from "./handler-insights.js";
import {
  applyValidatorMiddlewareSchemas,
  collectValidatorMiddlewareSchemas,
  type ValidatorMiddlewareSchemas,
} from "./validator-middleware.js";

const DEFAULT_METHOD_CALLEES = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "all",
  "options",
  "head",
] as const;
const ALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const METHODS_BY_CALLEE: Record<string, readonly string[]> = {
  get: ["GET"],
  post: ["POST"],
  put: ["PUT"],
  patch: ["PATCH"],
  delete: ["DELETE"],
  options: ["OPTIONS"],
  head: ["HEAD"],
  all: ALL_METHODS,
};
const ON_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
// App/router methods that return the app, so a chain through them keeps the same receiver.
const CHAIN_METHODS = new Set([
  ...DEFAULT_METHOD_CALLEES,
  "on",
  "route",
  "use",
  "basePath",
  "mount",
  "notFound",
  "onError",
  "openapi",
  "doc",
  "doc31",
]);
// `new Hono()`, `new OpenAPIHono()`, `express()`, `Router()`, `express.Router()`, `createApp()`.
const ROUTER_FACTORY_RE = /^(?:express|Router|Hono)$|(?:App|Router|Hono)$/;
// Untyped parameters and object-literal stubs named like an app or router.
const ROUTER_NAME_RE = /^(?:app|api|router|server|hono)$|(?:App|Api|Router|Server|Hono)$/;
// Type annotations such as `Hono`, `OpenAPIHono`, `Router`, `express.Application`.
const ROUTER_TYPE_RE = /^(?:Hono|Express|Application|Router|IRouter)$|(?:App|Router|Hono)$/;

type ChainAnalysis = {
  root: t.Node;
  basePaths: string[];
  expressRoutePaths: string[] | null;
};

type CallContext = {
  rootBinding: Binding | null;
  owner: Binding | null;
  basePaths: string[];
};

type RouteRecord = {
  context: CallContext;
  methods: string[];
  paths: string[];
  handler: t.Node;
  validators: ValidatorMiddlewareSchemas;
  callComments: t.Comment[];
  statement: t.Node | null;
};

type MountRecord = {
  context: CallContext;
  prefix: string;
};

type ImportMountRecord = MountRecord & {
  filePath: string;
};

export type CallExpressionRouteSourceOptions = {
  methodCallees?: readonly string[] | undefined;
  onCallee?: string | undefined;
  routeCallee?: string | undefined;
  useCallee?: string | undefined;
  basePathCallee?: string | undefined;
  fileExtensions?: string[] | undefined;
};

const moduleFileASTCache = new Map<string, t.File>();
const moduleFileContentCache = new Map<string, CachedFileContent>();

export class CallExpressionRouteSource implements FrameworkSource {
  private readonly fileASTCache: Map<string, t.File>;
  private readonly fileContentCache: Map<string, CachedFileContent>;
  private readonly entryFileName: string | undefined;

  constructor(
    public readonly config: ResolvedOpenApiConfig,
    private readonly options: CallExpressionRouteSourceOptions = {},
    private readonly performanceProfile?: GenerationPerformanceProfile,
    runtime?: SharedGenerationRuntime,
  ) {
    this.fileASTCache = runtime?.routeScan.fileASTCache ?? moduleFileASTCache;
    this.fileContentCache = runtime?.routeScan.fileContentCache ?? moduleFileContentCache;
    this.entryFileName = resolveEntryFileName(config.framework.modulePath);
  }

  public getScanRoots(): string[] {
    const modulePath = this.config.framework.modulePath;
    if (modulePath) {
      const resolved = path.resolve(modulePath);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return [path.dirname(resolved)];
      }

      return [resolved];
    }

    return [this.config.apiDir];
  }

  public shouldProcessFile(fileName: string): boolean {
    if (this.entryFileName && fileName !== this.entryFileName) {
      return false;
    }

    const extensions = this.options.fileExtensions ?? [".ts", ".tsx", ".js", ".mjs"];
    return extensions.some((extension) => fileName.endsWith(extension));
  }

  public getRoutePath(filePath: string): string {
    const scanRoot = normalizePath(this.getScanRoots()[0] ?? this.config.apiDir);
    const normalizedPath = normalizePath(filePath);
    const rootIndex = normalizedPath.indexOf(scanRoot);
    if (rootIndex === -1) {
      return "/";
    }

    let relativePath = normalizedPath
      .substring(rootIndex + scanRoot.length)
      .replace(/\.(t|j)sx?$/, "")
      .replace(/\/index$/, "");
    if (!relativePath.startsWith("/")) {
      relativePath = `/${relativePath}`;
    }

    return relativePath.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  }

  public precheckFile(filePath: string): boolean {
    const content = this.readFile(filePath);
    if (this.config.includeOpenApiRoutes && !content.includes("@openapi")) {
      return false;
    }

    return /\.(get|post|put|patch|delete|all|options|head|on|route|use|basePath)\s*\(/.test(
      content,
    );
  }

  public processFile(filePath: string): DiscoveredRoute[] {
    return this.collectRoutes(filePath, "", new Set());
  }

  private collectRoutes(
    filePath: string,
    inheritedPrefix: string,
    activeFiles: Set<string>,
  ): DiscoveredRoute[] {
    const resolvedPath = path.resolve(filePath);
    if (activeFiles.has(resolvedPath) || !fs.existsSync(resolvedPath)) {
      return [];
    }
    activeFiles.add(resolvedPath);

    const ast = this.parseFile(resolvedPath);
    const routeRecords: RouteRecord[] = [];
    const mountsByBinding = new Map<Binding, MountRecord[]>();
    const importMounts: ImportMountRecord[] = [];
    const imports = new Map<string, string>();

    measurePerformance(this.performanceProfile, "analyzeRouteFilesMs", () => {
      traverse(ast, {
        ImportDeclaration: (nodePath: NodePath<t.ImportDeclaration>) => {
          const resolvedImport = resolveImportedFile(resolvedPath, nodePath.node.source.value);
          if (!resolvedImport) {
            return;
          }

          for (const specifier of nodePath.node.specifiers) {
            imports.set(specifier.local.name, resolvedImport);
          }
        },
        CallExpression: (nodePath: NodePath<t.CallExpression>) => {
          const calleeName = getCalleeName(nodePath.node);
          if (!calleeName || !this.isRouterCallee(calleeName)) {
            return;
          }

          const context = getCallContext(nodePath);
          if (!context) {
            return;
          }

          if (calleeName === this.getBasePathCallee()) {
            return;
          }

          if (this.isMountCall(nodePath.node, calleeName)) {
            this.recordMount(nodePath, calleeName, context, {
              imports,
              importMounts,
              mountsByBinding,
              filePath: resolvedPath,
            });
            return;
          }

          if (calleeName === this.getRouteCallee()) {
            // Express `router.route(path)`: the chained method calls carry the routes.
            return;
          }

          const methods = this.getMethodsForCall(nodePath.node, calleeName);
          const paths = this.getPathsForCall(nodePath.node, calleeName);
          // A route needs a handler: Express `app.get("env")` reads a setting.
          if (
            methods.length === 0 ||
            !paths ||
            paths.length === 0 ||
            (nodePath.node.arguments.length < 2 && getPathArguments(nodePath.node, 0))
          ) {
            return;
          }

          routeRecords.push({
            context,
            methods,
            paths,
            handler: getHandlerArgument(nodePath.node) ?? nodePath.node,
            validators: collectValidatorMiddlewareSchemas(nodePath.node),
            callComments: getChainedCallComments(nodePath.node),
            statement: nodePath.getStatementParent()?.node ?? null,
          });
        },
      });
    });

    const prefixes = createPrefixResolver(inheritedPrefix, mountsByBinding);
    const routesPerStatement = new Map<t.Node, number>();
    for (const record of routeRecords) {
      if (record.statement) {
        routesPerStatement.set(
          record.statement,
          (routesPerStatement.get(record.statement) ?? 0) + 1,
        );
      }
    }

    const routes: DiscoveredRoute[] = [];
    for (const record of routeRecords) {
      const comments =
        record.callComments.length > 0
          ? record.callComments
          : record.statement && routesPerStatement.get(record.statement) === 1
            ? record.statement.leadingComments
            : null;
      const jsDocDataTypes = extractJSDocFromComments(comments, resolvedPath);
      const dataTypesByPathParams = new Map<boolean, DataTypes>();
      const routePaths = uniqueValues(
        prefixes
          .forContext(record.context)
          .flatMap((prefix) =>
            record.paths.flatMap((routePath) =>
              expandCallExpressionPath(joinRawPaths(prefix, routePath)),
            ),
          ),
      );

      for (const routePath of routePaths) {
        const hasPathParams = extractPathParameters(routePath).length > 0;
        let dataTypes = dataTypesByPathParams.get(hasPathParams);
        if (!dataTypes) {
          dataTypes = applyValidatorMiddlewareSchemas(
            applyHandlerInsightsToDataTypes(jsDocDataTypes, record.handler, { hasPathParams }),
            record.validators,
          );
          dataTypesByPathParams.set(hasPathParams, dataTypes);
        }

        for (const method of record.methods) {
          routes.push({ method, filePath: resolvedPath, routePath, dataTypes });
        }
      }
    }

    for (const mount of importMounts) {
      for (const prefix of prefixes.forContext(mount.context)) {
        routes.push(
          ...this.collectRoutes(mount.filePath, joinRawPaths(prefix, mount.prefix), activeFiles),
        );
      }
    }

    activeFiles.delete(resolvedPath);
    return routes;
  }

  private recordMount(
    nodePath: NodePath<t.CallExpression>,
    calleeName: string,
    context: CallContext,
    state: {
      imports: Map<string, string>;
      importMounts: ImportMountRecord[];
      mountsByBinding: Map<Binding, MountRecord[]>;
      filePath: string;
    },
  ): void {
    const node = nodePath.node;
    const mountPaths = getPathArguments(node, 0);
    const prefixes = mountPaths ?? [""];
    const mounted = node.arguments.at(-1);
    if (!mounted || (mountPaths && node.arguments.length < 2)) {
      return;
    }

    const isRouteMount = calleeName === this.getRouteCallee();
    const mountedName = t.isIdentifier(mounted)
      ? mounted.name
      : t.isCallExpression(mounted) && t.isIdentifier(mounted.callee)
        ? mounted.callee.name
        : null;
    const binding = mountedName ? nodePath.scope.getBinding(mountedName) : undefined;
    const importedPath = mountedName ? state.imports.get(mountedName) : undefined;

    if (importedPath) {
      for (const prefix of prefixes) {
        state.importMounts.push({ context, prefix, filePath: importedPath });
      }
      return;
    }

    if (binding && t.isIdentifier(mounted) && binding.kind !== "module") {
      const records = state.mountsByBinding.get(binding) ?? [];
      records.push(...prefixes.map((prefix) => ({ context, prefix })));
      state.mountsByBinding.set(binding, records);
      return;
    }

    if (isRouteMount) {
      logger.warn(
        `Could not resolve the app mounted at "${prefixes.join(", ")}" in ${state.filePath}; ` +
          "its routes are not documented. Mount an identifier bound to a Hono app or a relative import.",
      );
    }
  }

  private isRouterCallee(calleeName: string): boolean {
    return (
      this.getMethodCallees().includes(calleeName) ||
      calleeName === this.getOnCallee() ||
      calleeName === this.getRouteCallee() ||
      calleeName === this.getUseCallee() ||
      calleeName === this.getBasePathCallee()
    );
  }

  private isMountCall(node: t.CallExpression, calleeName: string): boolean {
    if (calleeName === this.getRouteCallee()) {
      return node.arguments.length >= 2;
    }

    return calleeName === this.getUseCallee();
  }

  private getMethodsForCall(node: t.CallExpression, calleeName: string): string[] {
    if (calleeName === this.getOnCallee()) {
      return getOnMethods(node);
    }

    return this.getMethodCallees().includes(calleeName)
      ? [...(METHODS_BY_CALLEE[calleeName] ?? [])]
      : [];
  }

  private getPathsForCall(node: t.CallExpression, calleeName: string): string[] | null {
    if (calleeName === this.getOnCallee()) {
      return getPathArguments(node, 1);
    }

    return getPathArguments(node, 0) ?? analyzeChain(node.callee, true).expressRoutePaths;
  }

  private getMethodCallees(): readonly string[] {
    return this.options.methodCallees ?? DEFAULT_METHOD_CALLEES;
  }

  private getOnCallee(): string {
    return this.options.onCallee ?? "on";
  }

  private getRouteCallee(): string {
    return this.options.routeCallee ?? "route";
  }

  private getUseCallee(): string {
    return this.options.useCallee ?? "use";
  }

  private getBasePathCallee(): string {
    return this.options.basePathCallee ?? "basePath";
  }

  private readFile(filePath: string): string {
    const stat = fs.statSync(filePath);
    const cachedContent = this.fileContentCache.get(filePath);
    if (
      cachedContent &&
      cachedContent.mtimeMs === stat.mtimeMs &&
      cachedContent.size === stat.size
    ) {
      return cachedContent.content;
    }

    const content = measurePerformance(this.performanceProfile, "readRouteFilesMs", () =>
      fs.readFileSync(filePath, "utf-8"),
    );
    this.fileContentCache.set(filePath, {
      content,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    });
    this.fileASTCache.delete(filePath);
    return content;
  }

  private parseFile(filePath: string): t.File {
    const content = this.readFile(filePath);
    const cachedAst = this.fileASTCache.get(filePath);
    if (cachedAst) {
      return cachedAst;
    }

    const ast = measurePerformance(this.performanceProfile, "parseRouteFilesMs", () =>
      parseTypeScriptFile(content),
    );
    this.fileASTCache.set(filePath, ast);
    return ast;
  }
}

/**
 * Expands a Hono or Express route path into OpenAPI path templates. Optional parameters
 * (`/:id?`, Express 5 `{/:id}`) produce one path with and one without the parameter; the
 * full form comes first.
 */
export function expandCallExpressionPath(routePath: string): string[] {
  const variants = expandPathTemplate(routePath.trim(), { wildcards: 0 });
  return uniqueValues(variants.map(normalizeRoutePath));
}

export function convertCallExpressionPath(routePath: string): string {
  return expandCallExpressionPath(routePath)[0] ?? "/";
}

function expandPathTemplate(input: string, state: { wildcards: number }): string[] {
  let variants = [""];
  const append = (text: string) => {
    variants = variants.map((variant) => variant + text);
  };

  let index = 0;
  while (index < input.length) {
    const char = input[index] as string;

    if (char === ":") {
      const name = readParamName(input, index + 1);
      if (name) {
        index = skipParamConstraint(input, index + 1 + name.length);
        if (input[index] === "+") {
          index += 1;
        }
        if (input[index] === "?" || input[index] === "*") {
          index += 1;
          variants = [
            ...variants.map((variant) => `${variant}{${name}}`),
            ...variants.map((variant) => variant.replace(/\/$/, "")),
          ];
          continue;
        }

        append(`{${name}}`);
        continue;
      }
    }

    if (char === "*") {
      const name = readParamName(input, index + 1);
      if (name) {
        append(`{${name}}`);
        index += 1 + name.length;
        continue;
      }

      state.wildcards += 1;
      append(state.wildcards === 1 ? "{wildcard}" : `{wildcard${state.wildcards}}`);
      index += 1;
      continue;
    }

    if (char === "{") {
      const end = findClosingBracket(input, index);
      if (end !== -1) {
        const inner = expandPathTemplate(input.slice(index + 1, end), state);
        variants = [
          ...variants.flatMap((variant) => inner.map((innerVariant) => variant + innerVariant)),
          ...variants,
        ];
        index = end + 1;
        continue;
      }
    }

    append(char);
    index += 1;
  }

  return variants;
}

function readParamName(input: string, start: number): string | null {
  const match = /^[A-Za-z0-9_]+/.exec(input.slice(start));
  return match ? match[0] : null;
}

// Skips a Hono `{regex}` or Express 4 `(regex)` constraint after a parameter name.
function skipParamConstraint(input: string, start: number): number {
  const opener = input[start];
  if (opener !== "{" && opener !== "(") {
    return start;
  }

  const end = findClosingBracket(input, start);
  return end === -1 ? start : end + 1;
}

function findClosingBracket(input: string, start: number): number {
  const opener = input[start];
  const closer = opener === "{" ? "}" : ")";
  let depth = 0;
  for (let index = start; index < input.length; index += 1) {
    const char = input[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === opener) {
      depth += 1;
    } else if (char === closer) {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function normalizeRoutePath(routePath: string): string {
  const normalized = `/${routePath}`.replace(/\/+/g, "/").replace(/\/$/, "");
  return normalized || "/";
}

function joinRawPaths(...parts: string[]): string {
  return parts.filter(Boolean).join("/");
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)];
}

function getCalleeName(node: t.CallExpression): string | null {
  if (t.isMemberExpression(node.callee) && t.isIdentifier(node.callee.property)) {
    return node.callee.property.name;
  }

  return null;
}

function unwrapExpression(node: t.Node): t.Node {
  let current = node;
  while (
    t.isTSAsExpression(current) ||
    t.isTSSatisfiesExpression(current) ||
    t.isTSNonNullExpression(current) ||
    t.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }

  return current;
}

/**
 * Walks an app/router chain (`new Hono().basePath("/x").get(...)`) down to its root,
 * collecting `basePath()` prefixes and the nearest Express `route(path)` path.
 * `fromCallee` starts at the callee of a call, so the call itself is not part of the chain.
 */
function analyzeChain(start: t.Node, fromCallee = false): ChainAnalysis {
  const basePaths: string[] = [];
  let expressRoutePaths: string[] | null = null;
  let current = unwrapExpression(fromCallee && t.isMemberExpression(start) ? start.object : start);

  while (
    t.isCallExpression(current) &&
    t.isMemberExpression(current.callee) &&
    t.isIdentifier(current.callee.property) &&
    CHAIN_METHODS.has(current.callee.property.name)
  ) {
    const name = current.callee.property.name;
    if (name === "basePath") {
      const basePath = getPathArguments(current, 0)?.[0];
      if (basePath) {
        basePaths.unshift(basePath);
      }
    } else if (name === "route" && current.arguments.length === 1 && !expressRoutePaths) {
      expressRoutePaths = getPathArguments(current, 0);
    }

    current = unwrapExpression(current.callee.object);
  }

  return { root: current, basePaths, expressRoutePaths };
}

function getCallContext(nodePath: NodePath<t.CallExpression>): CallContext | null {
  const chain = analyzeChain(nodePath.node.callee, true);
  const scope = nodePath.scope;

  if (t.isIdentifier(chain.root)) {
    const binding = scope.getBinding(chain.root.name);
    if (!binding || !isRouterBinding(binding, new Set())) {
      return null;
    }

    return { rootBinding: binding, owner: null, basePaths: chain.basePaths };
  }

  if (!isRouterFactory(chain.root)) {
    return null;
  }

  return { rootBinding: null, owner: getChainOwner(nodePath), basePaths: chain.basePaths };
}

// The variable a chain rooted in `new Hono()` / `express()` is assigned to, if any.
function getChainOwner(nodePath: NodePath<t.CallExpression>): Binding | null {
  let current: NodePath = nodePath;
  while (true) {
    const parent = current.parentPath;
    const grandParent = parent?.parentPath;
    if (
      parent?.isMemberExpression() &&
      parent.node.object === current.node &&
      grandParent?.isCallExpression() &&
      grandParent.node.callee === parent.node
    ) {
      current = grandParent;
      continue;
    }

    if (
      parent &&
      (parent.isTSAsExpression() ||
        parent.isTSSatisfiesExpression() ||
        parent.isTSNonNullExpression() ||
        parent.isParenthesizedExpression())
    ) {
      current = parent;
      continue;
    }

    break;
  }

  const declarator = current.parentPath;
  if (
    declarator?.isVariableDeclarator() &&
    declarator.node.init === current.node &&
    t.isIdentifier(declarator.node.id)
  ) {
    return declarator.scope.getBinding(declarator.node.id.name) ?? null;
  }

  return null;
}

function isRouterBinding(binding: Binding, seen: Set<Binding>): boolean {
  if (seen.has(binding)) {
    return false;
  }
  seen.add(binding);

  if (binding.kind === "module") {
    return true;
  }

  const identifier = binding.identifier;
  const annotatedType = getAnnotatedTypeName(identifier);
  if (annotatedType) {
    return ROUTER_TYPE_RE.test(annotatedType);
  }

  if (binding.kind === "param") {
    return ROUTER_NAME_RE.test(identifier.name);
  }

  const declarator = binding.path;
  if (!declarator.isVariableDeclarator() || !declarator.node.init) {
    return false;
  }

  const init = unwrapExpression(declarator.node.init);
  if (t.isObjectExpression(init)) {
    return ROUTER_NAME_RE.test(identifier.name);
  }

  const { root } = analyzeChain(init);
  if (t.isIdentifier(root)) {
    const rootBinding = declarator.scope.getBinding(root.name);
    return Boolean(rootBinding && isRouterBinding(rootBinding, seen));
  }

  return isRouterFactory(root);
}

function getAnnotatedTypeName(identifier: t.Identifier): string | null {
  const annotation = identifier.typeAnnotation;
  if (!annotation || !t.isTSTypeAnnotation(annotation)) {
    return null;
  }

  const type = annotation.typeAnnotation;
  if (!t.isTSTypeReference(type)) {
    return "";
  }

  return t.isIdentifier(type.typeName) ? type.typeName.name : type.typeName.right.name;
}

function isRouterFactory(node: t.Node): boolean {
  if (t.isNewExpression(node) || t.isCallExpression(node)) {
    const callee = node.callee;
    const name = t.isIdentifier(callee)
      ? callee.name
      : t.isMemberExpression(callee) && t.isIdentifier(callee.property)
        ? callee.property.name
        : null;
    return name !== null && ROUTER_FACTORY_RE.test(name);
  }

  // `this.app.get(...)`, `server.router.get(...)`
  if (t.isMemberExpression(node) && t.isIdentifier(node.property)) {
    return ROUTER_NAME_RE.test(node.property.name);
  }

  return false;
}

function createPrefixResolver(
  inheritedPrefix: string,
  mountsByBinding: Map<Binding, MountRecord[]>,
): { forContext(context: CallContext): string[] } {
  const resolving = new Set<Binding>();

  const withBasePaths = (prefixes: string[], basePaths: string[]) =>
    prefixes.map((prefix) => joinRawPaths(prefix, ...basePaths));

  const mountPrefixes = (binding: Binding): string[] => {
    const mounts = mountsByBinding.get(binding);
    if (!mounts || mounts.length === 0 || resolving.has(binding)) {
      return [inheritedPrefix];
    }

    resolving.add(binding);
    const prefixes = mounts.flatMap((mount) =>
      forContext(mount.context).map((prefix) => joinRawPaths(prefix, mount.prefix)),
    );
    resolving.delete(binding);
    return prefixes;
  };

  const bindingPrefixes = (binding: Binding, seen: Set<Binding>): string[] => {
    const declarator = binding.path;
    if (seen.has(binding) || !declarator.isVariableDeclarator() || !declarator.node.init) {
      return mountPrefixes(binding);
    }
    seen.add(binding);

    const chain = analyzeChain(declarator.node.init);
    if (t.isIdentifier(chain.root)) {
      const rootBinding = declarator.scope.getBinding(chain.root.name);
      if (rootBinding) {
        return withBasePaths(bindingPrefixes(rootBinding, seen), chain.basePaths);
      }
    }

    return withBasePaths(mountPrefixes(binding), chain.basePaths);
  };

  const forContext = (context: CallContext): string[] => {
    const anchors = context.rootBinding
      ? bindingPrefixes(context.rootBinding, new Set())
      : context.owner
        ? mountPrefixes(context.owner)
        : [inheritedPrefix];
    return uniqueValues(withBasePaths(anchors, context.basePaths));
  };

  return { forContext };
}

function getPathArguments(node: t.CallExpression, index: number): string[] | null {
  const argument = node.arguments[index];
  const single = argument ? getStaticString(argument) : null;
  if (single !== null) {
    return [single];
  }

  if (t.isArrayExpression(argument)) {
    const values = argument.elements.map((element) => (element ? getStaticString(element) : null));
    return values.every((value): value is string => value !== null) && values.length > 0
      ? values
      : null;
  }

  return null;
}

function getStaticString(node: t.Node): string | null {
  if (t.isStringLiteral(node)) {
    return node.value;
  }

  if (t.isTemplateLiteral(node) && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }

  return null;
}

// JSDoc written directly above a chained call (`new Hono()\n  /** doc *\/\n  .get(...)`).
function getChainedCallComments(node: t.CallExpression): t.Comment[] {
  if (!t.isMemberExpression(node.callee)) {
    return [];
  }

  return [
    ...(node.callee.object.trailingComments ?? []),
    ...(node.callee.property.leadingComments ?? []),
  ].filter(
    (comment) =>
      comment.type === "CommentBlock" &&
      comment.value.startsWith("*") &&
      typeof comment.start === "number" &&
      typeof node.callee.end === "number" &&
      comment.start < node.callee.end,
  );
}

function getHandlerArgument(node: t.CallExpression): t.Node | null {
  for (let index = node.arguments.length - 1; index >= 0; index -= 1) {
    const argument = node.arguments[index];
    if (
      argument &&
      (t.isFunctionExpression(argument) ||
        t.isArrowFunctionExpression(argument) ||
        t.isIdentifier(argument) ||
        (t.isCallExpression(argument) && getFunctionLikeNode(argument)))
    ) {
      return argument;
    }
  }

  return null;
}

function getOnMethods(node: t.CallExpression): string[] {
  const methods = getPathArguments(node, 0) ?? [];
  return methods.map((method) => method.toUpperCase()).filter((method) => ON_METHODS.has(method));
}

function resolveImportedFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) {
    return null;
  }

  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.js"),
  ];
  return (
    candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ??
    null
  );
}

function resolveEntryFileName(modulePath: string | undefined): string | undefined {
  if (!modulePath) {
    return undefined;
  }

  const resolved = path.resolve(modulePath);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return path.basename(resolved);
  }

  return undefined;
}

function normalizePath(value: string): string {
  return path.resolve(value).replaceAll("\\", "/");
}
