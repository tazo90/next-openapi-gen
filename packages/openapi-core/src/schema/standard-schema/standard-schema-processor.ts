import fs from "node:fs";
import path from "node:path";

import { createJiti } from "jiti";
import type { Jiti } from "jiti";

import type { DiagnosticsCollector } from "../../diagnostics/collector.js";
import type { ContentType, OpenAPIDefinition, OpenApiSchema } from "../../shared/types.js";
import type { SchemaProcessorModule } from "../core/types.js";

/**
 * Converts schemas from any library that implements Standard JSON Schema
 * (https://standardschema.dev/json-schema), such as Zod 4.2+, ArkType 2.1.28+,
 * Valibot through `toStandardJsonSchema()`, VineJS or Sury.
 *
 * Unlike the Zod backend, which reads source code, this backend loads the
 * module that exports a referenced schema and asks the schema itself for its
 * JSON Schema. Request bodies and parameters use `jsonSchema.input()`;
 * responses use `jsonSchema.output()`, under `<Name>Output` when it differs.
 * Only the directions an operation uses become components.
 */

const SOURCE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", ".next", "dist", "build"]);
/**
 * Targets in order of preference. The generator's version processor turns
 * 2020-12 schemas into OpenAPI 3.0 form when needed, so `openapi-3.0` is not
 * requested; `draft-07` is the fallback the spec also recommends implementing.
 */
const JSON_SCHEMA_TARGETS = ["draft-2020-12", "draft-07"] as const;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const COMPONENT_NAME = /^[A-Za-z0-9._-]+$/;

type JsonObject = Record<string, unknown>;
type Direction = "input" | "output";

type StandardJsonSchemaConverter = {
  readonly input: (options: { readonly target: string }) => JsonObject;
  readonly output: (options: { readonly target: string }) => JsonObject;
};

type StandardProps = {
  readonly vendor?: unknown;
  readonly validate?: unknown;
  readonly jsonSchema?: Partial<StandardJsonSchemaConverter>;
};

/** A component and the `$defs` it refers to, keyed by component name. */
type Bundle = Record<string, OpenApiSchema>;

type ResolvedNames = {
  readonly input: string;
  readonly output: string;
};

export class StandardSchemaProcessor implements SchemaProcessorModule {
  public readonly kind = "standard-schema" as const;

  /** Components an operation has used so far. */
  private readonly definitions: Record<string, OpenApiSchema> = {};
  /** Every converted direction, registered in `definitions` on first use. */
  private readonly bundles = new Map<string, Bundle>();
  private readonly resolved = new Map<string, ResolvedNames | null>();
  private readonly modules = new Map<string, Record<string, unknown> | null>();
  /** Raw JSON of each hoisted `$defs` entry by component name, to tell a shared definition from a clash. */
  private readonly definitionSources = new Map<string, string>();
  private sourceFiles: string[] | undefined;
  private jiti: Jiti | undefined;

  constructor(
    private readonly schemaDirs: readonly string[],
    private readonly diagnostics?: DiagnosticsCollector,
  ) {}

  public getDefinedSchemas(): Record<string, OpenAPIDefinition> {
    return { ...this.definitions };
  }

  public resolveSchema(
    schemaName: string,
    contentType: ContentType = "response",
  ): OpenAPIDefinition | null {
    const name = this.getReferenceName(schemaName, contentType);
    return name === undefined ? null : (this.definitions[name] ?? null);
  }

  /** The component a `$ref` should point at, or `undefined` when this backend does not own the name. */
  public getReferenceName(schemaName: string, contentType: ContentType): string | undefined {
    const names = this.resolve(schemaName);
    if (!names) {
      return undefined;
    }
    const name = contentType === "response" ? names.output : names.input;
    Object.assign(this.definitions, this.bundles.get(name));
    return name;
  }

  /**
   * Source files a route that uses these names depends on, for the
   * generator's cache. Imports between schema files are not traced, and a
   * library may name a component after something other than its export (a
   * Zod `.meta({ id })`), so this is every schema source file as soon as one
   * of the names belongs to this backend.
   */
  public getDependencyFiles(schemaNames: Iterable<string>): string[] {
    for (const name of schemaNames) {
      if (this.resolved.get(name) || Object.hasOwn(this.definitions, name)) {
        return [...this.getSourceFiles()];
      }
    }
    return [];
  }

  private resolve(schemaName: string): ResolvedNames | null {
    const cached = this.resolved.get(schemaName);
    if (cached !== undefined) {
      return cached;
    }
    // Set first so a schema that refers back to itself cannot recurse.
    this.resolved.set(schemaName, null);
    const names = this.convertExport(schemaName);
    this.resolved.set(schemaName, names);
    return names;
  }

  private convertExport(schemaName: string): ResolvedNames | null {
    const found = this.findExport(schemaName);
    if (!found) {
      return null;
    }
    const { filePath, standard } = found;
    if (!isConverter(standard.jsonSchema)) {
      if (typeof standard.validate === "function") {
        this.diagnostics?.add({
          code: "standard-schema-without-json-schema",
          severity: "warning",
          message:
            `"${schemaName}" implements Standard Schema${formatVendor(standard.vendor)} but not Standard JSON Schema, ` +
            "so it cannot be converted to OpenAPI. Use a library version that implements Standard JSON Schema " +
            "(for example Zod 4.2+, ArkType 2.1.28+, or Valibot through toStandardJsonSchema()), or another schemaType.",
          filePath,
          metadata: {
            name: schemaName,
            vendor: typeof standard.vendor === "string" ? standard.vendor : "",
          },
        });
      }
      return null;
    }

    const input = convert(standard.jsonSchema, "input");
    const output = convert(standard.jsonSchema, "output");
    for (const [direction, result] of [
      ["input", input],
      ["output", output],
    ] as const) {
      if (result.schema) {
        continue;
      }
      const fallback = direction === "input" ? output.schema && "output" : input.schema && "input";
      this.diagnostics?.add({
        code: "standard-schema-conversion-failed",
        severity: "warning",
        message:
          `Could not convert the ${direction} of "${schemaName}" to JSON Schema (${result.errors.join("; ")}).` +
          (fallback ? ` Its ${fallback} schema is used instead.` : ""),
        filePath,
        metadata: { name: schemaName, direction },
      });
    }
    if (!input.schema && !output.schema) {
      return null;
    }

    const inputBundle = this.normalize((input.schema ?? output.schema)!, schemaName, "input");
    this.bundles.set(schemaName, inputBundle);
    if (!input.schema || !output.schema) {
      return { input: schemaName, output: schemaName };
    }

    const outputName = `${schemaName}Output`;
    const outputBundle = this.normalize(output.schema, outputName, "output");
    if (
      JSON.stringify(outputBundle[outputName]) ===
      JSON.stringify(rewriteSelfReferences(inputBundle[schemaName]!, schemaName, outputName))
    ) {
      return { input: schemaName, output: schemaName };
    }
    this.bundles.set(outputName, outputBundle);
    return { input: schemaName, output: outputName };
  }

  /**
   * Turns one library's JSON Schema into a component: drops `$schema`/`$id`,
   * moves `$defs`/`definitions` into their own components and rewrites the
   * references that pointed at them.
   */
  private normalize(raw: JsonObject, componentName: string, direction: Direction): Bundle {
    // A JSON round trip, not structuredClone: it drops anything that is not
    // JSON (functions, undefined) instead of throwing on it.
    const schema = JSON.parse(JSON.stringify(raw)) as JsonObject;
    const defs = {
      ...(isPlainObject(schema["definitions"]) ? schema["definitions"] : {}),
      ...(isPlainObject(schema["$defs"]) ? schema["$defs"] : {}),
    };
    delete schema["$schema"];
    delete schema["$id"];
    delete schema["$defs"];
    delete schema["definitions"];

    const defNames = new Map<string, string>();
    for (const [defName, defSchema] of Object.entries(defs)) {
      defNames.set(defName, this.pickDefinitionName(defName, componentName, defSchema, direction));
    }
    const rewrite = (node: unknown): unknown => rewriteReferences(node, componentName, defNames);

    const bundle: Bundle = { [componentName]: rewrite(schema) as OpenApiSchema };
    for (const [defName, defSchema] of Object.entries(defs)) {
      bundle[defNames.get(defName)!] = rewrite(defSchema) as OpenApiSchema;
    }
    return bundle;
  }

  /**
   * Keeps a library's own definition name (e.g. a Zod `.meta({ id })`) unless
   * another schema already uses that name for a different definition. An
   * output definition that differs from its input one becomes `<Name>Output`,
   * as top-level schemas do; anything else is prefixed with its schema's name.
   */
  private pickDefinitionName(
    defName: string,
    componentName: string,
    defSchema: unknown,
    direction: Direction,
  ): string {
    const source = JSON.stringify(defSchema);
    const candidates = direction === "output" ? [defName, `${defName}Output`] : [defName];
    for (const candidate of candidates) {
      const owner = this.definitionSources.get(candidate);
      if (
        COMPONENT_NAME.test(candidate) &&
        candidate !== componentName &&
        !this.resolved.has(candidate) &&
        (owner === undefined || owner === source)
      ) {
        this.definitionSources.set(candidate, source);
        return candidate;
      }
    }
    const prefixed = `${componentName}_${defName.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    this.definitionSources.set(prefixed, source);
    return prefixed;
  }

  private findExport(
    schemaName: string,
  ): { filePath: string; value: unknown; standard: StandardProps } | undefined {
    if (!IDENTIFIER.test(schemaName)) {
      return undefined;
    }
    const exportPattern = new RegExp(
      String.raw`\bexport\s+(?:declare\s+)?(?:const|let|var|function|class)\s+${escapeRegExp(schemaName)}\b|\bexport\s*\{[^}]*\b${escapeRegExp(schemaName)}\b[^}]*\}`,
    );

    const matches: { filePath: string; value: unknown; standard: StandardProps }[] = [];
    for (const filePath of this.getSourceFiles()) {
      let source: string;
      try {
        source = fs.readFileSync(filePath, "utf8");
      } catch {
        continue;
      }
      if (!exportPattern.test(source)) {
        continue;
      }
      const value = this.loadModule(filePath)?.[schemaName];
      const standard = getStandardProps(value);
      if (standard) {
        matches.push({ filePath, value, standard });
      }
    }

    const [first, ...rest] = matches;
    const conflicting = rest.filter((match) => match.value !== first?.value);
    if (first && conflicting.length > 0) {
      this.diagnostics?.add({
        code: "duplicate-schema-name",
        severity: "warning",
        message:
          `"${schemaName}" is exported by more than one schema file; using ${first.filePath} ` +
          `and ignoring ${conflicting.map((match) => match.filePath).join(", ")}.`,
        filePath: first.filePath,
        metadata: { name: schemaName },
      });
    }
    return first;
  }

  private loadModule(filePath: string): Record<string, unknown> | null {
    const cached = this.modules.get(filePath);
    if (cached !== undefined) {
      return cached;
    }
    let moduleExports: Record<string, unknown> | null = null;
    try {
      // The generator runs synchronously, so modules are loaded with jiti's
      // require-style call. jiti transpiles TypeScript and ESM-only packages.
      // `moduleCache: false` re-reads edited schema files on the next run in
      // long-lived processes such as `next dev`.
      this.jiti ??= createJiti(import.meta.url, { moduleCache: false, fsCache: false });
      const loaded: unknown = this.jiti(filePath);
      moduleExports = isObjectLike(loaded) ? (loaded as Record<string, unknown>) : null;
    } catch (error) {
      this.diagnostics?.add({
        code: "standard-schema-load-failed",
        severity: "warning",
        message: `Could not load ${filePath} to read its Standard Schema exports: ${
          error instanceof Error ? error.message : String(error)
        }`,
        filePath,
      });
    }
    this.modules.set(filePath, moduleExports);
    return moduleExports;
  }

  private getSourceFiles(): string[] {
    if (!this.sourceFiles) {
      const files: string[] = [];
      for (const dir of this.schemaDirs) {
        collectSourceFiles(dir, files);
      }
      this.sourceFiles = [...new Set(files)].toSorted();
    }
    return this.sourceFiles;
  }
}

/**
 * Asks the schema for one direction, trying each target in turn. Converters
 * may throw for a target they do not support or a type JSON Schema cannot
 * express (Zod throws for `.transform()` outputs), so every call is guarded.
 */
function convert(
  converter: StandardJsonSchemaConverter,
  direction: Direction,
): { schema?: JsonObject; errors: string[] } {
  const errors: string[] = [];
  for (const target of JSON_SCHEMA_TARGETS) {
    try {
      const schema = converter[direction]({ target });
      if (isPlainObject(schema)) {
        return { schema, errors };
      }
      errors.push(`${target}: returned ${schema === null ? "null" : typeof schema}`);
    } catch (error) {
      errors.push(`${target}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { errors };
}

function collectSourceFiles(dir: string, files: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".")) {
        collectSourceFiles(fullPath, files);
      }
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !/\.d\.[cm]?ts$/.test(entry.name)
    ) {
      files.push(fullPath);
    }
  }
}

function getStandardProps(value: unknown): StandardProps | undefined {
  // ArkType schemas are callable, so functions count as schema objects too.
  if (!isObjectLike(value)) {
    return undefined;
  }
  const standard = (value as { "~standard"?: unknown })["~standard"];
  return isObjectLike(standard) ? standard : undefined;
}

function isConverter(value: unknown): value is StandardJsonSchemaConverter {
  return (
    isObjectLike(value) &&
    typeof (value as Partial<StandardJsonSchemaConverter>).input === "function" &&
    typeof (value as Partial<StandardJsonSchemaConverter>).output === "function"
  );
}

function rewriteReferences(
  node: unknown,
  componentName: string,
  defNames: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => rewriteReferences(item, componentName, defNames));
  }
  if (!isPlainObject(node)) {
    return node;
  }
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    result[key] =
      key === "$ref" && typeof value === "string"
        ? rewriteReference(value, componentName, defNames)
        : rewriteReferences(value, componentName, defNames);
  }
  return result;
}

function rewriteReference(
  ref: string,
  componentName: string,
  defNames: ReadonlyMap<string, string>,
): string {
  if (ref === "#") {
    return `#/components/schemas/${componentName}`;
  }
  const match = /^#\/(?:\$defs|definitions)\/([^/]+)(\/.*)?$/.exec(ref);
  if (match) {
    const defName = decodePointerSegment(match[1]!);
    const target = defNames.get(defName);
    if (target) {
      return `#/components/schemas/${target}${match[2] ?? ""}`;
    }
  }
  if (ref.startsWith("#/")) {
    return `#/components/schemas/${componentName}${ref.slice(1)}`;
  }
  return ref;
}

/** Lets an output schema that only differs by its own self-references compare equal to the input. */
function rewriteSelfReferences(schema: OpenApiSchema, from: string, to: string): unknown {
  const fromRef = `#/components/schemas/${from}`;
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isPlainObject(node)) return node;
    const result: JsonObject = {};
    for (const [key, value] of Object.entries(node)) {
      result[key] =
        key === "$ref" &&
        typeof value === "string" &&
        (value === fromRef || value.startsWith(`${fromRef}/`))
          ? `#/components/schemas/${to}${value.slice(fromRef.length)}`
          : visit(value);
    }
    return result;
  };
  return visit(schema);
}

function decodePointerSegment(segment: string): string {
  return decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~");
}

function formatVendor(vendor: unknown): string {
  return typeof vendor === "string" && vendor ? ` (vendor "${vendor}")` : "";
}

function escapeRegExp(value: string): string {
  return value.replace(/[$]/g, "\\$");
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
