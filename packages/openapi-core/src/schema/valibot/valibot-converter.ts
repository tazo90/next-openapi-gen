import fs from "fs";
import path from "path";

import * as t from "@babel/types";

import type { DiagnosticsCollector } from "../../diagnostics/collector.js";
import { IGNORED_SOURCE_DIRECTORIES } from "../../shared/ignored-directories.js";
import type { JsonValue } from "../../shared/json.js";
import { logger } from "../../shared/logger.js";
import { parseTypeScriptFile } from "../../shared/parse-typescript.js";
import { SymbolResolver } from "../../shared/symbol-resolver.js";
import type { ContentType, DiagnosticSeverity, OpenApiSchema } from "../../shared/types.js";
import { applyNullableWrapper } from "../zod/nullability.js";
import { applyZodStringFormat } from "../zod/string-formats.js";
import {
  applyValibotAction,
  applyValibotTransformation,
  isKnownValibotPipeItem,
  VALIBOT_TRANSFORMATIONS,
  type ValibotActionContext,
} from "./valibot-actions.js";
import {
  collectValibotImports,
  getValibotCallName,
  getValibotInferredSchemaName,
  hasValibotImports,
  type ValibotImports,
} from "./valibot-imports.js";

type ValibotFileAccess = Pick<
  typeof fs,
  "existsSync" | "readdirSync" | "statSync" | "readFileSync"
>;

/** Request payloads are described by a schema's input type, responses by its output type. */
type ValibotMode = "input" | "output";

type ReExport = { source: string; imported: string | null; exported: string | null };

type ValibotFile = {
  filePath: string;
  imports: ValibotImports;
  /** Top-level `const` initializers and enum declarations by local name. */
  bindings: Map<string, t.Node>;
  /** Exported name -> local name. */
  exports: Map<string, string>;
  /** Local name -> import it came from. */
  importBindings: Map<string, { source: string; imported: string }>;
  reExports: ReExport[];
  /** Local type alias name -> schema it infers from (`type User = v.InferOutput<typeof UserSchema>`). */
  inferredTypes: Map<string, string>;
};

type ValibotDeclaration = { file: ValibotFile; localName: string; node: t.Node };

type ComponentNames = Record<ValibotMode, string>;

type ConversionContext = {
  file: ValibotFile;
  mode: ValibotMode;
  /** Non-exported helper schemas currently being inlined, to break cycles. */
  inlineStack: Set<string>;
};

const NOT_STATIC = Symbol("not-static");

/** Valibot functions that wrap a schema without changing its JSON shape. */
const PASS_THROUGH_WRAPPERS: ReadonlySet<string> = new Set([
  "cache",
  "config",
  "fallback",
  "message",
]);

/** Valibot exports that are not schemas (parsing, issue and config utilities). */
const NON_SCHEMA_FUNCTIONS: ReadonlySet<string> = new Set([
  "assert",
  "deleteGlobalConfig",
  "deleteGlobalMessage",
  "deleteSchemaMessage",
  "deleteSpecificMessage",
  "entriesFromList",
  "entriesFromObjects",
  "flatten",
  "getDefault",
  "getDefaults",
  "getDescription",
  "getDotPath",
  "getExamples",
  "getFallback",
  "getFallbacks",
  "getGlobalConfig",
  "getGlobalMessage",
  "getMetadata",
  "getSchemaMessage",
  "getSpecificMessage",
  "getTitle",
  "is",
  "isOfKind",
  "isOfType",
  "isValiError",
  "parse",
  "parser",
  "safeParse",
  "safeParser",
  "setGlobalConfig",
  "setGlobalMessage",
  "setSchemaMessage",
  "setSpecificMessage",
  "summarize",
]);

/** Valibot schema functions the converter understands. */
const SCHEMA_FUNCTIONS: ReadonlySet<string> = new Set([
  "any",
  "array",
  "bigint",
  "blob",
  "boolean",
  "custom",
  "date",
  "enum",
  "exactOptional",
  "fallback",
  "file",
  "function",
  "instance",
  "intersect",
  "keyof",
  "lazy",
  "literal",
  "looseObject",
  "looseTuple",
  "map",
  "nan",
  "never",
  "nonNullable",
  "nonNullish",
  "nonOptional",
  "null",
  "nullable",
  "nullish",
  "number",
  "object",
  "objectWithRest",
  "omit",
  "optional",
  "partial",
  "pick",
  "picklist",
  "pipe",
  "promise",
  "record",
  "required",
  "set",
  "strictObject",
  "strictTuple",
  "string",
  "symbol",
  "tuple",
  "tupleWithRest",
  "undefined",
  "undefinedable",
  "union",
  "unknown",
  "unwrap",
  "variant",
  "void",
]);

const OPTIONAL_WRAPPERS: ReadonlySet<string> = new Set(["optional", "exactOptional", "nullish"]);

function isValibotMode(contentType: ContentType | undefined): ValibotMode {
  return contentType === "response" || !contentType ? "output" : "input";
}

function unwrapExpression(node: t.Node): t.Node {
  let current = node;
  while (
    t.isTSAsExpression(current) ||
    t.isTSSatisfiesExpression(current) ||
    t.isTSNonNullExpression(current) ||
    t.isTSTypeAssertion(current) ||
    t.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function getPropertyKey(property: t.ObjectProperty): string | null {
  if (property.computed) {
    return t.isStringLiteral(property.key) ? property.key.value : null;
  }
  if (t.isIdentifier(property.key)) return property.key.name;
  if (t.isStringLiteral(property.key)) return property.key.value;
  if (t.isNumericLiteral(property.key)) return String(property.key.value);
  return null;
}

function isRefOnly(schema: OpenApiSchema): boolean {
  return typeof schema.$ref === "string" && Object.keys(schema).length === 1;
}

function toEnumSchema(values: Array<string | number>): OpenApiSchema {
  if (values.every((value) => typeof value === "string")) {
    return { type: "string", enum: values };
  }
  if (values.every((value) => typeof value === "number")) {
    return {
      type: values.every((value) => Number.isInteger(value)) ? "integer" : "number",
      enum: values,
    };
  }
  return { enum: values };
}

/**
 * Converts Valibot schemas declared in `schemaDir` (and, as a fallback, in route files) to
 * OpenAPI schemas by reading their source AST — Valibot is never executed.
 *
 * Exported schemas become `components.schemas` entries referenced by name. When a schema's
 * input and output differ (`v.pipe(v.string(), v.transform(Number), v.number())`, or an
 * `v.optional(..., default)` that always has a value in responses), the input shape keeps the
 * schema name and the output shape is emitted as `<Name>Output`.
 */
export class ValibotSchemaConverter {
  private readonly schemaDirs: string[];
  private readonly apiDir: string | undefined;
  private readonly fileAccess: ValibotFileAccess;
  private readonly diagnostics: DiagnosticsCollector | undefined;
  private readonly fileASTCache: Map<string, t.File>;
  private readonly symbolResolver: SymbolResolver;

  private readonly files = new Map<string, ValibotFile | null>();
  private readonly schemas: Record<string, OpenApiSchema> = {};
  private readonly componentNames = new Map<string, ComponentNames>();
  private readonly componentOwners = new Map<string, string>();
  private readonly componentFiles = new Map<string, Set<string>>();
  private readonly inProgress = new Set<string>();
  private readonly dependencyStack: Set<string>[] = [];
  private readonly emittedDiagnostics = new Set<string>();

  /** Exported schemas in schemaDir by name. */
  private schemaIndex: Map<string, ValibotDeclaration> | null = null;
  /** Schemas declared in route files, indexed only when a name is not found in schemaDir. */
  private routeIndex: Map<string, ValibotDeclaration> | null = null;
  /** Type alias name -> schema declaration it infers from. */
  private readonly typeIndex = new Map<string, ValibotDeclaration>();

  constructor(
    schemaDir: string | string[],
    options: {
      apiDir?: string | undefined;
      diagnostics?: DiagnosticsCollector | undefined;
      fileASTCache?: Map<string, t.File> | undefined;
      fileAccess?: ValibotFileAccess | undefined;
      /** Shares import resolution (and its cache) with the other schema converters. */
      symbolResolver?: SymbolResolver | undefined;
    } = {},
  ) {
    const dirs = Array.isArray(schemaDir) ? schemaDir : [schemaDir];
    this.schemaDirs = dirs.map((dir) => path.resolve(dir));
    this.apiDir = options.apiDir ? path.resolve(options.apiDir) : undefined;
    this.fileAccess = options.fileAccess ?? fs;
    this.diagnostics = options.diagnostics;
    this.fileASTCache = options.fileASTCache ?? new Map();
    this.symbolResolver =
      options.symbolResolver ?? new SymbolResolver(this.fileAccess, this.fileASTCache);
  }

  /** All converted component schemas, keyed by component name. */
  public getDefinedSchemas(): Record<string, OpenApiSchema> {
    return { ...this.schemas };
  }

  /** Whether `name` (a schema or a type inferred from one) is a Valibot schema. */
  public hasSchema(name: string): boolean {
    return this.findDeclaration(name) !== null;
  }

  /**
   * Converts the schema `name` and returns the component schema for the request (`input`) or
   * response (`output`) side, or `null` when `name` is not a Valibot schema.
   */
  public resolveSchema(name: string, contentType?: ContentType): OpenApiSchema | null {
    const componentName = this.getSchemaReferenceName(name, contentType);
    return componentName ? (this.schemas[componentName] ?? null) : null;
  }

  /** The component name to `$ref` for `name`, or `null` when `name` is not a Valibot schema. */
  public getSchemaReferenceName(name: string, contentType?: ContentType): string | null {
    const declaration = this.findDeclaration(name);
    if (!declaration) {
      return null;
    }
    return this.ensureComponent(declaration)[isValibotMode(contentType)];
  }

  /** Converts every exported Valibot schema in schemaDir. */
  public preprocessSchemaDirectories(): void {
    for (const declaration of this.getSchemaIndex().values()) {
      this.ensureComponent(declaration);
    }
  }

  /** Source files a component was built from, for the generator cache. */
  public getSchemaFiles(name: string): string[] {
    return [...(this.componentFiles.get(name) ?? [])];
  }

  private findDeclaration(name: string): ValibotDeclaration | null {
    const schemaIndex = this.getSchemaIndex();
    const direct = schemaIndex.get(name) ?? this.typeIndex.get(name);
    if (direct) {
      return direct;
    }
    return this.getRouteIndex().get(name) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Indexing
  // ---------------------------------------------------------------------------

  private getSchemaIndex(): Map<string, ValibotDeclaration> {
    if (this.schemaIndex) {
      return this.schemaIndex;
    }

    this.schemaIndex = new Map();
    for (const dir of this.schemaDirs) {
      for (const filePath of this.listSourceFiles(dir)) {
        this.indexFile(filePath, this.schemaIndex, true);
      }
    }
    return this.schemaIndex;
  }

  private getRouteIndex(): Map<string, ValibotDeclaration> {
    if (this.routeIndex) {
      return this.routeIndex;
    }

    this.routeIndex = new Map();
    if (this.apiDir) {
      const schemaFiles = new Set(this.schemaDirs.flatMap((dir) => this.listSourceFiles(dir)));
      for (const filePath of this.listSourceFiles(this.apiDir)) {
        if (!schemaFiles.has(filePath)) {
          this.indexFile(filePath, this.routeIndex, false);
        }
      }
    }
    return this.routeIndex;
  }

  private indexFile(
    filePath: string,
    index: Map<string, ValibotDeclaration>,
    exportedOnly: boolean,
  ): void {
    const file = this.loadFile(filePath);
    if (!file || !hasValibotImports(file.imports)) {
      return;
    }

    const exportedLocals = new Set(file.exports.values());
    for (const [localName, node] of file.bindings) {
      if (exportedOnly && !exportedLocals.has(localName)) continue;
      if (!this.isSchemaExpression(node, file)) continue;

      const existing = index.get(localName);
      if (existing) {
        this.addDiagnostic(
          "duplicate-valibot-schema-name",
          "warning",
          `Valibot schema "${localName}" is declared in ${existing.file.filePath} and ${filePath}; the first declaration is used.`,
          filePath,
          { name: localName, firstFilePath: existing.file.filePath },
        );
        continue;
      }
      index.set(localName, { file, localName, node });
    }

    for (const [typeName, schemaName] of file.inferredTypes) {
      const declaration = this.resolveBinding(schemaName, file);
      if (declaration && !this.typeIndex.has(typeName)) {
        this.typeIndex.set(typeName, declaration);
      }
    }
  }

  private listSourceFiles(target: string): string[] {
    const files: string[] = [];
    const visit = (entry: string): void => {
      let stat: fs.Stats;
      try {
        stat = this.fileAccess.statSync(entry);
      } catch {
        return;
      }
      if (stat.isFile()) {
        if (/\.(?:[cm]?ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) files.push(entry);
        return;
      }
      if (!stat.isDirectory()) return;
      for (const name of this.fileAccess.readdirSync(entry).toSorted()) {
        if (IGNORED_SOURCE_DIRECTORIES.has(name)) continue;
        visit(path.join(entry, name));
      }
    };
    if (this.fileAccess.existsSync(target)) {
      visit(target);
    }
    return files;
  }

  private loadFile(filePath: string): ValibotFile | null {
    const normalizedPath = path.resolve(filePath);
    const cached = this.files.get(normalizedPath);
    if (cached !== undefined) {
      this.dependencyStack.at(-1)?.add(normalizedPath);
      return cached;
    }

    let ast = this.fileASTCache.get(normalizedPath) ?? this.fileASTCache.get(filePath);
    if (!ast) {
      try {
        ast = parseTypeScriptFile(this.fileAccess.readFileSync(normalizedPath, "utf-8"));
        this.fileASTCache.set(normalizedPath, ast);
      } catch (error) {
        logger.debug(`Valibot converter could not parse ${normalizedPath}: ${String(error)}`);
        this.files.set(normalizedPath, null);
        return null;
      }
    }

    const file = collectFileInfo(normalizedPath, ast);
    this.files.set(normalizedPath, file);
    this.dependencyStack.at(-1)?.add(normalizedPath);
    return file;
  }

  /** Resolves `name` as seen from `file` to its top-level declaration, following imports. */
  private resolveBinding(name: string, file: ValibotFile, depth = 0): ValibotDeclaration | null {
    if (depth > 16) {
      return null;
    }

    const local = file.bindings.get(name);
    if (local) {
      return { file, localName: name, node: local };
    }

    const imported = file.importBindings.get(name);
    if (!imported) {
      return null;
    }

    const targetFile = this.loadImportedFile(imported.source, file.filePath);
    return targetFile ? this.resolveExport(imported.imported, targetFile, depth + 1) : null;
  }

  private resolveExport(
    exportedName: string,
    file: ValibotFile,
    depth: number,
    visiting: Set<string> = new Set(),
  ): ValibotDeclaration | null {
    if (depth > 16) {
      return null;
    }

    const localName = file.exports.get(exportedName);
    if (localName) {
      return this.resolveBinding(localName, file, depth);
    }

    const visitKey = `${file.filePath}\0${exportedName}`;
    if (visiting.has(visitKey)) {
      return null;
    }
    visiting.add(visitKey);
    try {
      for (const reExport of file.reExports) {
        if (reExport.exported !== null && reExport.exported !== exportedName) continue;
        const targetFile = this.loadImportedFile(reExport.source, file.filePath);
        if (!targetFile) continue;
        const resolved = this.resolveExport(
          reExport.imported ?? exportedName,
          targetFile,
          depth + 1,
          visiting,
        );
        if (resolved) return resolved;
      }
      return null;
    } finally {
      visiting.delete(visitKey);
    }
  }

  private loadImportedFile(source: string, fromFilePath: string): ValibotFile | null {
    const resolvedPath = this.symbolResolver.resolveImportPath(fromFilePath, source);
    return resolvedPath ? this.loadFile(resolvedPath) : null;
  }

  private isSchemaExpression(node: t.Node, file: ValibotFile, depth = 0): boolean {
    const expression = unwrapExpression(node);
    if (t.isCallExpression(expression)) {
      const name = getValibotCallName(expression, file.imports);
      return name !== null && !NON_SCHEMA_FUNCTIONS.has(name) && !isKnownValibotPipeItem(name);
    }
    if (t.isIdentifier(expression) && depth < 16) {
      const target = this.resolveBinding(expression.name, file);
      return target !== null && this.isSchemaExpression(target.node, target.file, depth + 1);
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Components
  // ---------------------------------------------------------------------------

  private ensureComponent(declaration: ValibotDeclaration): ComponentNames {
    const key = declarationKey(declaration);
    const cached = this.componentNames.get(key);
    if (cached) {
      return cached;
    }

    const name = declaration.localName;
    const owner = this.componentOwners.get(name);
    if (owner && owner !== key) {
      // Two different schemas share a name; the first one owns the component.
      return this.componentNames.get(owner) ?? { input: name, output: name };
    }
    if (this.inProgress.has(key)) {
      return { input: name, output: name };
    }

    this.componentOwners.set(name, key);
    this.inProgress.add(key);
    const dependencies = new Set<string>([declaration.file.filePath]);
    this.dependencyStack.push(dependencies);
    try {
      const convert = (mode: ValibotMode): OpenApiSchema =>
        this.convert(declaration.node, {
          file: declaration.file,
          mode,
          inlineStack: new Set([key]),
        });
      const input = convert("input");
      const output = convert("output");
      const names: ComponentNames =
        JSON.stringify(input) === JSON.stringify(output)
          ? { input: name, output: name }
          : { input: name, output: `${name}Output` };

      this.schemas[names.input] = input;
      this.schemas[names.output] = output;
      this.componentNames.set(key, names);
      for (const componentName of new Set([names.input, names.output])) {
        this.componentFiles.set(componentName, dependencies);
      }
      return names;
    } finally {
      this.dependencyStack.pop();
      for (const filePath of dependencies) {
        this.dependencyStack.at(-1)?.add(filePath);
      }
      this.inProgress.delete(key);
    }
  }

  /**
   * Whether `declaration` may use its name as a component name. The schemaDir declaration owns
   * a name; a same-named schema imported from elsewhere is inlined instead of shadowing it.
   */
  private ownsComponentName(declaration: ValibotDeclaration): boolean {
    const key = declarationKey(declaration);
    const indexed = this.getSchemaIndex().get(declaration.localName);
    if (indexed && declarationKey(indexed) !== key) {
      return false;
    }
    const owner = this.componentOwners.get(declaration.localName);
    return !owner || owner === key;
  }

  private refTo(declaration: ValibotDeclaration, mode: ValibotMode): OpenApiSchema {
    return { $ref: `#/components/schemas/${this.ensureComponent(declaration)[mode]}` };
  }

  // ---------------------------------------------------------------------------
  // Conversion
  // ---------------------------------------------------------------------------

  private convert(node: t.Node | null | undefined, context: ConversionContext): OpenApiSchema {
    if (!node) {
      return {};
    }

    const expression = unwrapExpression(node);

    if (t.isIdentifier(expression)) {
      return this.convertIdentifier(expression.name, context);
    }

    if (t.isCallExpression(expression)) {
      const name = getValibotCallName(expression, context.file.imports);
      if (name) {
        return this.convertCall(name, expression, context);
      }
    }

    this.addDiagnostic(
      "unsupported-valibot-expression",
      "warning",
      `Unsupported expression "${expression.type}" in a Valibot schema was emitted as an empty schema.`,
      context.file.filePath,
      { nodeType: expression.type, line: expression.loc?.start.line },
    );
    return {};
  }

  private convertIdentifier(name: string, context: ConversionContext): OpenApiSchema {
    const declaration = this.resolveBinding(name, context.file);
    if (!declaration || !this.isSchemaExpression(declaration.node, declaration.file)) {
      this.addDiagnostic(
        "unresolved-valibot-reference",
        "warning",
        `Could not resolve "${name}" to a Valibot schema; emitting an empty schema.`,
        context.file.filePath,
        { name },
      );
      return {};
    }

    const key = declarationKey(declaration);
    const exported = [...declaration.file.exports.values()].includes(declaration.localName);
    if (
      (exported && this.ownsComponentName(declaration)) ||
      context.inlineStack.has(key) ||
      this.inProgress.has(key)
    ) {
      return this.refTo(declaration, context.mode);
    }

    context.inlineStack.add(key);
    try {
      return this.convert(declaration.node, { ...context, file: declaration.file });
    } finally {
      context.inlineStack.delete(key);
    }
  }

  /** Converts `node`, inlining a referenced schema instead of emitting a `$ref` to it. */
  private convertInline(node: t.Node | undefined, context: ConversionContext): OpenApiSchema {
    const expression = node ? unwrapExpression(node) : node;
    if (expression && t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      if (declaration && this.isSchemaExpression(declaration.node, declaration.file)) {
        const key = declarationKey(declaration);
        if (!context.inlineStack.has(key)) {
          context.inlineStack.add(key);
          try {
            return this.convertInline(declaration.node, { ...context, file: declaration.file });
          } finally {
            context.inlineStack.delete(key);
          }
        }
      }
    }
    return this.convert(expression, context);
  }

  private convertCall(
    name: string,
    node: t.CallExpression,
    context: ConversionContext,
  ): OpenApiSchema {
    const args = node.arguments;
    const arg = (index: number): t.Expression | undefined => {
      const value = args[index];
      return value && t.isExpression(value) ? value : undefined;
    };

    switch (name) {
      case "string":
        return { type: "string" };
      case "number":
      case "nan":
        return { type: "number" };
      case "boolean":
        return { type: "boolean" };
      case "bigint":
        return { type: "integer", format: "int64" };
      case "date":
        return { type: "string", format: "date-time" };
      case "blob":
      case "file":
        return applyZodStringFormat({ type: "string" }, "binary");
      case "null":
        return { type: "null" };
      case "any":
      case "unknown":
      case "undefined":
      case "void":
        return {};
      case "never":
        return { not: {} };
      case "literal":
        return this.convertLiteral(arg(0), context);
      case "picklist":
        return this.convertPicklist(arg(0), context);
      case "enum":
        return this.convertEnum(arg(0), context);
      case "object":
      case "looseObject":
      case "strictObject":
      case "objectWithRest":
        return this.convertObject(name, arg(0), arg(1), context);
      case "array":
        return { type: "array", items: this.convert(arg(0), context) };
      case "set":
        return { type: "array", uniqueItems: true, items: this.convert(arg(0), context) };
      case "record":
      case "map":
        return { type: "object", additionalProperties: this.convert(arg(1), context) };
      case "tuple":
      case "strictTuple":
      case "looseTuple":
      case "tupleWithRest":
        return this.convertTuple(name, arg(0), arg(1), context);
      case "union":
        return this.convertUnion(arg(0), context);
      case "variant":
        return this.convertVariant(arg(0), arg(1), context);
      case "intersect":
        return {
          allOf: this.getArrayElements(arg(0), context).map((item) => this.convert(item, context)),
        };
      case "lazy":
        return this.convertLazy(arg(0), context);
      case "optional":
      case "exactOptional":
      case "undefinedable":
        return this.withDefault(this.convert(arg(0), context), arg(1), context);
      case "nullable":
      case "nullish":
        return this.withDefault(
          applyNullableWrapper(this.convert(arg(0), context)),
          arg(1),
          context,
        );
      case "nonOptional":
      case "unwrap":
        return this.convert(arg(0), context);
      case "nonNullable":
      case "nonNullish":
        return stripNullable(this.convert(arg(0), context));
      case "pipe":
        return this.convertPipe(node, context);
      case "partial":
      case "required":
      case "pick":
      case "omit":
        return this.convertObjectTransform(name, arg(0), arg(1), context);
      case "keyof": {
        const base = this.convertInline(arg(0), context);
        return { type: "string", enum: Object.keys(base.properties ?? {}) };
      }
      case "instance": {
        const target = arg(0);
        if (t.isIdentifier(target, { name: "Date" })) {
          return { type: "string", format: "date-time" };
        }
        if (t.isIdentifier(target, { name: "File" }) || t.isIdentifier(target, { name: "Blob" })) {
          return applyZodStringFormat({ type: "string" }, "binary");
        }
        return this.unsupportedSchema(name, context);
      }
      case "custom":
      case "function":
      case "promise":
      case "symbol":
        return this.unsupportedSchema(name, context);
      default:
        if (PASS_THROUGH_WRAPPERS.has(name)) {
          return this.convert(arg(0), context);
        }
        if (isKnownValibotPipeItem(name)) {
          this.addDiagnostic(
            "valibot-action-outside-pipe",
            "warning",
            `Valibot action "${name}" is used as a schema; wrap it in v.pipe(schema, ${name}(...)).`,
            context.file.filePath,
            { name },
          );
          return {};
        }
        this.addDiagnostic(
          "unknown-valibot-function",
          "warning",
          `Unknown Valibot function "${name}" was emitted as an empty schema.`,
          context.file.filePath,
          { name },
        );
        return {};
    }
  }

  private unsupportedSchema(name: string, context: ConversionContext): OpenApiSchema {
    this.addDiagnostic(
      "unsupported-valibot-schema",
      "info",
      `Valibot "${name}" schema has no JSON Schema equivalent and was emitted as an empty schema.`,
      context.file.filePath,
      { name },
    );
    return {};
  }

  private convertLiteral(
    node: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const value = this.resolveStatic(node, context.file);
    if (typeof value === "string") return { type: "string", enum: [value] };
    if (typeof value === "boolean") return { type: "boolean", enum: [value] };
    if (typeof value === "number") {
      return { type: Number.isInteger(value) ? "integer" : "number", enum: [value] };
    }
    if (typeof value === "bigint")
      return { type: "integer", format: "int64", enum: [Number(value)] };
    this.reportUnresolvedArgument("literal", context);
    return {};
  }

  private convertPicklist(
    node: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const value = this.resolveStatic(node, context.file);
    if (
      Array.isArray(value) &&
      value.every((option) => typeof option === "string" || typeof option === "number")
    ) {
      return toEnumSchema(value);
    }
    this.reportUnresolvedArgument("picklist", context);
    return {};
  }

  private convertEnum(node: t.Expression | undefined, context: ConversionContext): OpenApiSchema {
    const expression = node ? unwrapExpression(node) : undefined;
    let values: unknown[] | null = null;

    if (expression && t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      if (declaration && t.isTSEnumDeclaration(declaration.node)) {
        values = getTsEnumValues(declaration.node);
      }
    }
    if (!values) {
      const value = this.resolveStatic(expression, context.file);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        values = Object.values(value);
      }
    }

    if (
      values &&
      values.every((option) => typeof option === "string" || typeof option === "number")
    ) {
      return toEnumSchema(values);
    }
    this.reportUnresolvedArgument("enum", context);
    return {};
  }

  private convertObject(
    name: string,
    entriesNode: t.Expression | undefined,
    restNode: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const { properties, required } = this.collectEntries(entriesNode, context);
    const schema: OpenApiSchema = { type: "object", properties };
    if (required.length > 0) {
      schema.required = required;
    }
    if (name === "strictObject") {
      schema.additionalProperties = false;
    } else if (name === "objectWithRest") {
      schema.additionalProperties = this.convert(restNode, context);
    }
    return schema;
  }

  private collectEntries(
    node: t.Node | undefined,
    context: ConversionContext,
    depth = 0,
  ): { properties: Record<string, OpenApiSchema>; required: string[] } {
    const properties: Record<string, OpenApiSchema> = {};
    const required: string[] = [];
    const merge = (entries: { properties: Record<string, OpenApiSchema>; required: string[] }) => {
      for (const [key, value] of Object.entries(entries.properties)) {
        properties[key] = value;
        const index = required.indexOf(key);
        if (index !== -1) required.splice(index, 1);
      }
      required.push(...entries.required);
    };

    const expression = node ? unwrapExpression(node) : undefined;
    if (!expression || depth > 16) {
      return { properties, required };
    }

    if (t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      if (declaration) {
        return this.collectEntries(
          declaration.node,
          { ...context, file: declaration.file },
          depth + 1,
        );
      }
    }

    // `X.entries` where X is an object schema.
    if (
      t.isMemberExpression(expression) &&
      !expression.computed &&
      t.isIdentifier(expression.property, { name: "entries" })
    ) {
      return this.collectSchemaEntries(expression.object, context, depth + 1);
    }

    if (t.isCallExpression(expression)) {
      const name = getValibotCallName(expression, context.file.imports);
      if (name === "entriesFromObjects") {
        for (const item of this.getArrayElements(expression.arguments[0], context)) {
          merge(this.collectSchemaEntries(item, context, depth + 1));
        }
        return { properties, required };
      }
      if (name === "entriesFromList") {
        const keys = this.resolveStatic(expression.arguments[0], context.file);
        if (Array.isArray(keys)) {
          const value = this.convert(expression.arguments[1], context);
          const optional = this.isOptionalEntry(expression.arguments[1], context);
          for (const key of keys) {
            properties[String(key)] = value;
            if (!optional) required.push(String(key));
          }
          return { properties, required };
        }
      }
    }

    if (!t.isObjectExpression(expression)) {
      this.addDiagnostic(
        "unresolved-valibot-entries",
        "warning",
        `Could not resolve Valibot object entries from "${expression.type}"; the object has no properties.`,
        context.file.filePath,
        { nodeType: expression.type },
      );
      return { properties, required };
    }

    for (const property of expression.properties) {
      if (t.isSpreadElement(property)) {
        merge(this.collectEntries(property.argument, context, depth + 1));
        continue;
      }
      if (!t.isObjectProperty(property)) continue;
      const key = getPropertyKey(property);
      if (key === null) {
        this.reportUnresolvedArgument("object key", context);
        continue;
      }
      merge({
        properties: { [key]: this.convert(property.value, context) },
        required: this.isOptionalEntry(property.value, context) ? [] : [key],
      });
    }

    return { properties, required };
  }

  /** Entries of an object schema expression (`UserSchema` or `v.object({...})`). */
  private collectSchemaEntries(
    node: t.Node | undefined,
    context: ConversionContext,
    depth: number,
  ): { properties: Record<string, OpenApiSchema>; required: string[] } {
    const expression = node ? unwrapExpression(node) : undefined;
    if (expression && t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      if (declaration) {
        return this.collectSchemaEntries(
          declaration.node,
          { ...context, file: declaration.file },
          depth + 1,
        );
      }
    }
    if (expression && t.isCallExpression(expression) && depth <= 16) {
      const name = getValibotCallName(expression, context.file.imports);
      if (name && ["object", "looseObject", "strictObject", "objectWithRest"].includes(name)) {
        return this.collectEntries(expression.arguments[0], context, depth + 1);
      }
    }
    const schema = this.convertInline(expression, context);
    return {
      properties: schema.properties ?? {},
      required: schema.required ?? [],
    };
  }

  /** Whether an object entry may be omitted (`v.optional`, `v.exactOptional`, `v.nullish`). */
  private isOptionalEntry(
    node: t.Node | undefined,
    context: ConversionContext,
    depth = 0,
  ): boolean {
    const expression = node ? unwrapExpression(node) : undefined;
    if (!expression || depth > 16) return false;

    if (t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      return declaration
        ? this.isOptionalEntry(declaration.node, { ...context, file: declaration.file }, depth + 1)
        : false;
    }
    if (!t.isCallExpression(expression)) return false;

    const name = getValibotCallName(expression, context.file.imports);
    if (name && OPTIONAL_WRAPPERS.has(name)) {
      // A default makes the value always present in the parsed output.
      return !(context.mode === "output" && expression.arguments.length > 1);
    }
    if (name === "pipe" || (name && PASS_THROUGH_WRAPPERS.has(name))) {
      return this.isOptionalEntry(expression.arguments[0], context, depth + 1);
    }
    return false;
  }

  private convertTuple(
    name: string,
    itemsNode: t.Expression | undefined,
    restNode: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const prefixItems = this.getArrayElements(itemsNode, context).map((item) =>
      this.convert(item, context),
    );
    const schema: OpenApiSchema = { type: "array", prefixItems, minItems: prefixItems.length };
    if (name === "tupleWithRest") {
      schema.items = this.convert(restNode, context);
    } else if (name === "strictTuple" || (name === "tuple" && context.mode === "output")) {
      // `v.tuple` accepts and strips extra items; `v.strictTuple` rejects them.
      schema.items = false;
      schema.maxItems = prefixItems.length;
    }
    return schema;
  }

  private convertUnion(node: t.Expression | undefined, context: ConversionContext): OpenApiSchema {
    const options = this.getArrayElements(node, context).filter(
      (option) => !this.isUndefinedSchema(option, context),
    );
    const schemas = options.map((option) => this.convert(option, context));
    const nonNull = schemas.filter((schema) => schema.type !== "null");
    const hasNull = nonNull.length !== schemas.length;

    let union: OpenApiSchema;
    const literalType = nonNull[0]?.type;
    if (
      nonNull.length > 1 &&
      typeof literalType === "string" &&
      nonNull.every(
        (schema) =>
          schema.type === literalType &&
          Array.isArray(schema.enum) &&
          Object.keys(schema).length === 2,
      )
    ) {
      union = { type: literalType, enum: nonNull.flatMap((schema) => schema.enum ?? []) };
    } else if (nonNull.length === 1 && nonNull[0]) {
      union = nonNull[0];
    } else {
      union = { anyOf: nonNull };
    }

    return hasNull ? applyNullableWrapper(union) : union;
  }

  private isUndefinedSchema(node: t.Node, context: ConversionContext): boolean {
    const expression = unwrapExpression(node);
    if (!t.isCallExpression(expression)) return false;
    const name = getValibotCallName(expression, context.file.imports);
    return name === "undefined" || name === "void";
  }

  private convertVariant(
    keyNode: t.Expression | undefined,
    optionsNode: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const key = this.resolveStatic(keyNode, context.file);
    const oneOf = this.getArrayElements(optionsNode, context).map((option) =>
      this.convert(option, context),
    );
    if (typeof key !== "string") {
      this.reportUnresolvedArgument("variant", context);
      return { oneOf };
    }

    const mapping: Record<string, string> = {};
    for (const option of oneOf) {
      if (!option.$ref) continue;
      const componentName = option.$ref.slice(option.$ref.lastIndexOf("/") + 1);
      const discriminatorValue = this.schemas[componentName]?.properties?.[key]?.enum;
      if (discriminatorValue?.length === 1 && typeof discriminatorValue[0] === "string") {
        mapping[discriminatorValue[0]] = option.$ref;
      }
    }

    return {
      type: "object",
      discriminator: {
        propertyName: key,
        ...(Object.keys(mapping).length > 0 ? { mapping } : {}),
      },
      oneOf,
    };
  }

  private convertLazy(node: t.Expression | undefined, context: ConversionContext): OpenApiSchema {
    if (node && (t.isArrowFunctionExpression(node) || t.isFunctionExpression(node))) {
      if (!t.isBlockStatement(node.body)) {
        return this.convert(node.body, context);
      }
      const returned = node.body.body.find((statement) => t.isReturnStatement(statement));
      if (returned && t.isReturnStatement(returned) && returned.argument) {
        return this.convert(returned.argument, context);
      }
    }
    this.reportUnresolvedArgument("lazy", context);
    return {};
  }

  private convertPipe(node: t.CallExpression, context: ConversionContext): OpenApiSchema {
    const items = this.flattenPipe(node, context.file);
    if (items.length === 0) {
      return {};
    }

    const kinds = items.map((item, index) => this.classifyPipeItem(item, index));
    let start = 0;
    let end = items.length - 1;
    if (context.mode === "input") {
      const stop = kinds.findIndex((kind, index) => index > 0 && kind.kind !== "action");
      if (stop !== -1) end = stop - 1;
    } else {
      start = kinds.findLastIndex((kind) => kind.kind === "schema");
      if (start === -1) start = 0;
    }

    const first = items[start];
    let schema = first ? this.convert(first.node, { ...context, file: first.file }) : {};
    const ref = isRefOnly(schema) ? schema.$ref : undefined;
    if (ref) {
      schema = { allOf: [{ $ref: ref }] };
    }

    const reportUnknownAction = (actionName: string): void =>
      this.addDiagnostic(
        "unknown-valibot-action",
        "warning",
        `Unknown Valibot pipe action "${actionName}" was ignored during OpenAPI schema conversion.`,
        context.file.filePath,
        { name: actionName },
      );

    for (let index = start + 1; index <= end; index++) {
      const item = items[index];
      const kind = kinds[index];
      if (!item || !kind) continue;
      if (!kind.call) {
        reportUnknownAction(kind.name);
      } else if (kind.kind === "transformation") {
        schema = applyValibotTransformation(kind.name, kind.call, schema);
      } else {
        const actionContext: ValibotActionContext = {
          resolveStatic: (argument) => {
            const value = this.resolveStatic(argument, item.file);
            return value === NOT_STATIC ? undefined : value;
          },
          reportUnresolvedArgument: (actionName) =>
            this.reportUnresolvedArgument(actionName, context),
          reportUnknownAction,
        };
        schema = applyValibotAction(kind.name, kind.call, schema, actionContext);
      }
    }

    const allOf = schema.allOf;
    if (ref && Object.keys(schema).length === 1 && allOf?.length === 1) {
      return { $ref: ref };
    }
    return schema;
  }

  /** Pipe items in order, with nested `v.pipe(...)` calls spliced in and bindings followed. */
  private flattenPipe(
    node: t.CallExpression,
    file: ValibotFile,
    depth = 0,
  ): Array<{ node: t.Node; file: ValibotFile }> {
    const items: Array<{ node: t.Node; file: ValibotFile }> = [];
    for (const argument of node.arguments) {
      const expression = unwrapExpression(argument);
      if (
        depth < 16 &&
        t.isCallExpression(expression) &&
        getValibotCallName(expression, file.imports) === "pipe"
      ) {
        items.push(...this.flattenPipe(expression, file, depth + 1));
        continue;
      }
      if (t.isIdentifier(expression)) {
        const declaration = this.resolveBinding(expression.name, file);
        const init = declaration ? unwrapExpression(declaration.node) : null;
        if (declaration && init && t.isCallExpression(init)) {
          const name = getValibotCallName(init, declaration.file.imports);
          if (name && isKnownValibotPipeItem(name)) {
            items.push({ node: init, file: declaration.file });
            continue;
          }
        }
      }
      items.push({ node: argument, file });
    }
    return items;
  }

  private classifyPipeItem(
    item: { node: t.Node; file: ValibotFile },
    index: number,
  ): {
    kind: "schema" | "transformation" | "action";
    name: string;
    call: t.CallExpression | null;
  } {
    const expression = unwrapExpression(item.node);
    if (t.isCallExpression(expression)) {
      const name = getValibotCallName(expression, item.file.imports);
      if (name && VALIBOT_TRANSFORMATIONS.has(name)) {
        return { kind: "transformation", name, call: expression };
      }
      if (name && isKnownValibotPipeItem(name)) {
        return { kind: "action", name, call: expression };
      }
      // Items after the first are actions unless they are a known schema, so an unknown
      // name there is reported as an unknown action.
      if (
        name &&
        (SCHEMA_FUNCTIONS.has(name) ||
          PASS_THROUGH_WRAPPERS.has(name) ||
          (index === 0 && !NON_SCHEMA_FUNCTIONS.has(name)))
      ) {
        return { kind: "schema", name, call: expression };
      }
      return { kind: "action", name: name ?? describeCallee(expression), call: null };
    }
    if (this.isSchemaExpression(expression, item.file)) {
      return { kind: "schema", name: "", call: null };
    }
    return { kind: "action", name: describeCallee(expression), call: null };
  }

  private convertObjectTransform(
    name: string,
    baseNode: t.Expression | undefined,
    keysNode: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    const base = this.convertInline(baseNode, context);
    if (!base.properties) {
      this.addDiagnostic(
        "unresolved-valibot-entries",
        "warning",
        `v.${name}() needs an object schema; its argument did not resolve to one.`,
        context.file.filePath,
        { name },
      );
      return base;
    }

    const keysValue = keysNode ? this.resolveStatic(keysNode, context.file) : undefined;
    const keys = Array.isArray(keysValue) ? keysValue.map(String) : undefined;
    if (keysNode && !keys) {
      this.reportUnresolvedArgument(name, context);
    }

    const properties = { ...base.properties };
    let required = [...(base.required ?? [])];
    switch (name) {
      case "pick":
        for (const key of Object.keys(properties)) {
          if (!keys?.includes(key)) delete properties[key];
        }
        required = required.filter((key) => key in properties);
        break;
      case "omit":
        for (const key of keys ?? []) delete properties[key];
        required = required.filter((key) => key in properties);
        break;
      case "partial":
        required = keys ? required.filter((key) => !keys.includes(key)) : [];
        break;
      case "required":
        required = [...new Set([...required, ...(keys ?? Object.keys(properties))])];
        break;
    }

    const schema: OpenApiSchema = { ...base, properties };
    if (required.length > 0) {
      schema.required = required;
    } else {
      delete schema.required;
    }
    return schema;
  }

  private withDefault(
    schema: OpenApiSchema,
    defaultNode: t.Expression | undefined,
    context: ConversionContext,
  ): OpenApiSchema {
    if (!defaultNode) {
      return schema;
    }
    const value = this.resolveStatic(defaultNode, context.file);
    if (value === NOT_STATIC || value === undefined || typeof value === "bigint") {
      // Function defaults (`() => new Date()`) are computed at parse time.
      return schema;
    }
    const acceptsNull =
      schema.nullable === true || Boolean(schema.anyOf?.some((option) => option.type === "null"));
    if (!(value === null ? acceptsNull : defaultFitsType(value, schema.type))) {
      // The default feeds the input side of a transforming pipe (`v.optional(toNumber, "1")`),
      // so it does not describe the transformed output.
      return schema;
    }
    if (isRefOnly(schema)) {
      return { allOf: [schema], default: value as JsonValue };
    }
    return { ...schema, default: value as JsonValue };
  }

  private getArrayElements(node: t.Node | undefined, context: ConversionContext): t.Node[] {
    let expression = node ? unwrapExpression(node) : undefined;
    if (expression && t.isIdentifier(expression)) {
      const declaration = this.resolveBinding(expression.name, context.file);
      if (declaration) expression = unwrapExpression(declaration.node);
    }
    if (expression && t.isArrayExpression(expression)) {
      return expression.elements.filter((element): element is t.Expression =>
        Boolean(element && t.isExpression(element)),
      );
    }
    this.reportUnresolvedArgument("options", context);
    return [];
  }

  // ---------------------------------------------------------------------------
  // Static evaluation
  // ---------------------------------------------------------------------------

  private resolveStatic(node: t.Node | null | undefined, file: ValibotFile, depth = 0): unknown {
    if (!node || depth > 16) {
      return NOT_STATIC;
    }

    const expression = unwrapExpression(node);
    if (t.isStringLiteral(expression) || t.isBooleanLiteral(expression)) return expression.value;
    if (t.isNumericLiteral(expression)) return expression.value;
    if (t.isNullLiteral(expression)) return null;
    if (t.isBigIntLiteral(expression)) return BigInt(expression.value);
    if (t.isTemplateLiteral(expression) && expression.expressions.length === 0) {
      return expression.quasis.map((quasi) => quasi.value.cooked ?? "").join("");
    }
    if (
      t.isUnaryExpression(expression) &&
      expression.operator === "-" &&
      t.isNumericLiteral(expression.argument)
    ) {
      return -expression.argument.value;
    }
    if (t.isIdentifier(expression)) {
      if (expression.name === "undefined") return undefined;
      const declaration = this.resolveBinding(expression.name, file);
      return declaration
        ? this.resolveStatic(declaration.node, declaration.file, depth + 1)
        : NOT_STATIC;
    }
    if (t.isArrayExpression(expression)) {
      const values: unknown[] = [];
      for (const element of expression.elements) {
        if (!element) return NOT_STATIC;
        if (t.isSpreadElement(element)) {
          const spread = this.resolveStatic(element.argument, file, depth + 1);
          if (!Array.isArray(spread)) return NOT_STATIC;
          values.push(...spread);
          continue;
        }
        const value = this.resolveStatic(element, file, depth + 1);
        if (value === NOT_STATIC) return NOT_STATIC;
        values.push(value);
      }
      return values;
    }
    if (t.isObjectExpression(expression)) {
      const value: Record<string, unknown> = {};
      for (const property of expression.properties) {
        if (t.isSpreadElement(property)) {
          const spread = this.resolveStatic(property.argument, file, depth + 1);
          if (!spread || typeof spread !== "object" || Array.isArray(spread)) return NOT_STATIC;
          Object.assign(value, spread);
          continue;
        }
        if (!t.isObjectProperty(property)) return NOT_STATIC;
        const key = getPropertyKey(property);
        const propertyValue = this.resolveStatic(property.value, file, depth + 1);
        if (key === null || propertyValue === NOT_STATIC) return NOT_STATIC;
        value[key] = propertyValue;
      }
      return value;
    }
    if (t.isMemberExpression(expression)) {
      const objectValue = this.resolveStatic(expression.object, file, depth + 1);
      const key = expression.computed
        ? this.resolveStatic(expression.property, file, depth + 1)
        : t.isIdentifier(expression.property)
          ? expression.property.name
          : NOT_STATIC;
      if (
        objectValue &&
        typeof objectValue === "object" &&
        (typeof key === "string" || typeof key === "number") &&
        key in objectValue
      ) {
        return (objectValue as Record<string, unknown>)[key];
      }
      if (t.isIdentifier(expression.object) && typeof key === "string") {
        const declaration = this.resolveBinding(expression.object.name, file);
        if (declaration && t.isTSEnumDeclaration(declaration.node)) {
          const member = declaration.node.members.find(
            (enumMember) =>
              (t.isIdentifier(enumMember.id) ? enumMember.id.name : enumMember.id.value) === key,
          );
          const values = getTsEnumValues(declaration.node);
          const index = member ? declaration.node.members.indexOf(member) : -1;
          if (index !== -1) return values[index];
        }
      }
      return NOT_STATIC;
    }
    // `Object.values(X)` / `Object.keys(X)` over a static object.
    if (
      t.isCallExpression(expression) &&
      t.isMemberExpression(expression.callee) &&
      t.isIdentifier(expression.callee.object, { name: "Object" }) &&
      t.isIdentifier(expression.callee.property) &&
      ["values", "keys"].includes(expression.callee.property.name)
    ) {
      const target = expression.arguments[0];
      if (target && t.isIdentifier(target)) {
        const declaration = this.resolveBinding(target.name, file);
        if (declaration && t.isTSEnumDeclaration(declaration.node)) {
          return expression.callee.property.name === "values"
            ? getTsEnumValues(declaration.node)
            : declaration.node.members.map((member) =>
                t.isIdentifier(member.id) ? member.id.name : member.id.value,
              );
        }
      }
      const value = this.resolveStatic(target, file, depth + 1);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return expression.callee.property.name === "values"
          ? Object.values(value)
          : Object.keys(value);
      }
    }
    return NOT_STATIC;
  }

  // ---------------------------------------------------------------------------
  // Diagnostics
  // ---------------------------------------------------------------------------

  private reportUnresolvedArgument(name: string, context: ConversionContext): void {
    this.addDiagnostic(
      "unresolved-valibot-argument",
      "warning",
      `Could not statically resolve the argument of Valibot "${name}"; the constraint was skipped.`,
      context.file.filePath,
      { name },
    );
  }

  private addDiagnostic(
    code: string,
    severity: DiagnosticSeverity,
    message: string,
    filePath: string,
    metadata: Record<string, unknown>,
  ): void {
    const key = `${code}|${filePath}|${JSON.stringify(metadata)}`;
    if (this.emittedDiagnostics.has(key)) {
      return;
    }
    this.emittedDiagnostics.add(key);
    logger.debug(message);
    this.diagnostics?.add({ code, severity, message, filePath, metadata });
  }
}

function declarationKey(declaration: ValibotDeclaration): string {
  return `${declaration.file.filePath}#${declaration.localName}`;
}

function describeCallee(node: t.Node): string {
  if (t.isCallExpression(node)) {
    if (t.isIdentifier(node.callee)) return node.callee.name;
    if (t.isMemberExpression(node.callee) && t.isIdentifier(node.callee.property)) {
      return node.callee.property.name;
    }
  }
  return t.isIdentifier(node) ? node.name : node.type;
}

function defaultFitsType(value: unknown, type: OpenApiSchema["type"]): boolean {
  if (type === undefined || Array.isArray(type)) {
    return true;
  }
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return true;
  }
}

function stripNullable(schema: OpenApiSchema): OpenApiSchema {
  if (schema.nullable) {
    const { nullable: _nullable, ...rest } = schema;
    return rest;
  }
  const options = schema.anyOf;
  if (options) {
    const nonNull = options.filter((option) => option.type !== "null");
    if (nonNull.length !== options.length) {
      const { anyOf: _anyOf, ...rest } = schema;
      return nonNull.length === 1 && Object.keys(rest).length === 0 && nonNull[0]
        ? nonNull[0]
        : { ...rest, anyOf: nonNull };
    }
  }
  return schema;
}

function getTsEnumValues(declaration: t.TSEnumDeclaration): Array<string | number> {
  const values: Array<string | number> = [];
  let next = 0;
  for (const member of declaration.members) {
    const initializer = member.initializer;
    if (initializer && t.isStringLiteral(initializer)) {
      values.push(initializer.value);
      continue;
    }
    if (initializer && t.isNumericLiteral(initializer)) {
      next = initializer.value;
    } else if (
      initializer &&
      t.isUnaryExpression(initializer) &&
      initializer.operator === "-" &&
      t.isNumericLiteral(initializer.argument)
    ) {
      next = -initializer.argument.value;
    }
    values.push(next);
    next += 1;
  }
  return values;
}

function collectFileInfo(filePath: string, ast: t.File): ValibotFile {
  const file: ValibotFile = {
    filePath,
    imports: collectValibotImports(ast),
    bindings: new Map(),
    exports: new Map(),
    importBindings: new Map(),
    reExports: [],
    inferredTypes: new Map(),
  };

  const collectDeclaration = (declaration: t.Node, exported: boolean): void => {
    if (t.isVariableDeclaration(declaration)) {
      for (const declarator of declaration.declarations) {
        if (t.isIdentifier(declarator.id) && declarator.init) {
          file.bindings.set(declarator.id.name, declarator.init);
          if (exported) file.exports.set(declarator.id.name, declarator.id.name);
        }
      }
    } else if (t.isTSEnumDeclaration(declaration)) {
      file.bindings.set(declaration.id.name, declaration);
      if (exported) file.exports.set(declaration.id.name, declaration.id.name);
    } else if (t.isTSTypeAliasDeclaration(declaration)) {
      const schemaName = getValibotInferredSchemaName(declaration.typeAnnotation, file.imports);
      if (schemaName) file.inferredTypes.set(declaration.id.name, schemaName);
    }
  };

  for (const statement of ast.program.body) {
    if (t.isImportDeclaration(statement)) {
      for (const specifier of statement.specifiers) {
        if (t.isImportSpecifier(specifier)) {
          file.importBindings.set(specifier.local.name, {
            source: statement.source.value,
            imported: t.isIdentifier(specifier.imported)
              ? specifier.imported.name
              : specifier.imported.value,
          });
        } else if (t.isImportDefaultSpecifier(specifier)) {
          file.importBindings.set(specifier.local.name, {
            source: statement.source.value,
            imported: "default",
          });
        }
      }
      continue;
    }

    if (t.isExportNamedDeclaration(statement)) {
      if (statement.declaration) {
        collectDeclaration(statement.declaration, true);
        continue;
      }
      for (const specifier of statement.specifiers) {
        if (!t.isExportSpecifier(specifier)) continue;
        const exported = t.isIdentifier(specifier.exported)
          ? specifier.exported.name
          : specifier.exported.value;
        if (statement.source) {
          file.reExports.push({
            source: statement.source.value,
            imported: specifier.local.name,
            exported,
          });
        } else {
          file.exports.set(exported, specifier.local.name);
        }
      }
      continue;
    }

    if (t.isExportAllDeclaration(statement)) {
      file.reExports.push({ source: statement.source.value, imported: null, exported: null });
      continue;
    }

    collectDeclaration(statement, false);
  }

  return file;
}
