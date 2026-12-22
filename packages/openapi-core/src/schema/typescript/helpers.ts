import * as t from "@babel/types";

import type {
  JsonValue,
  OpenAPIDefinition,
  OpenApiMediaTypeDefinition,
  OpenApiSchemaLike,
  PropertyOptions,
  SchemaType,
} from "../../shared/types.js";

export function normalizeSchemaTypes(schemaType: SchemaType | SchemaType[]): SchemaType[] {
  return Array.isArray(schemaType) ? schemaType : [schemaType];
}

export function normalizeSchemaDirs(schemaDir: string | string[]): string[] {
  return Array.isArray(schemaDir) ? schemaDir : [schemaDir];
}

export function getSchemaProcessorErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function splitGenericTypeArguments(typeArgsString: string): string[] {
  const args: string[] = [];
  let currentArg = "";
  let bracketDepth = 0;

  for (let i = 0; i < typeArgsString.length; i++) {
    const char = typeArgsString[i];

    if (char === "<") {
      bracketDepth++;
    } else if (char === ">") {
      bracketDepth--;
    } else if (char === "," && bracketDepth === 0) {
      args.push(currentArg.trim());
      currentArg = "";
      continue;
    }

    currentArg += char;
  }

  if (currentArg.trim()) {
    args.push(currentArg.trim());
  }

  return args;
}

export function parseGenericTypeString(
  genericTypeString: string,
): { baseTypeName: string; typeArguments: string[] } | null {
  const match = genericTypeString.match(/^([^<]+)<(.+)>$/);
  if (!match) {
    return null;
  }

  const baseTypeName = (match[1] as string).trim();
  const typeArgsString = (match[2] as string).trim();

  return {
    baseTypeName,
    typeArguments: splitGenericTypeArguments(typeArgsString),
  };
}

export function createTypeReferenceFromString(typeString: string): any {
  if (!typeString.includes("<")) {
    return {
      type: "TSTypeReference",
      typeName: {
        type: "Identifier",
        name: typeString,
      },
    };
  }

  const parsed = parseGenericTypeString(typeString);
  if (!parsed) {
    return {
      type: "TSTypeReference",
      typeName: {
        type: "Identifier",
        name: typeString,
      },
    };
  }

  return {
    type: "TSTypeReference",
    typeName: {
      type: "Identifier",
      name: parsed.baseTypeName,
    },
    typeParameters: {
      type: "TSTypeParameterInstantiation",
      params: parsed.typeArguments.map((arg) => createTypeReferenceFromString(arg)),
    },
  };
}

export function extractKeysFromLiteralType(node: any): string[] {
  if (t.isTSLiteralType(node) && t.isStringLiteral(node.literal)) {
    return [node.literal.value];
  }

  if (t.isTSUnionType(node)) {
    const keys: string[] = [];
    node.types.forEach((type: any) => {
      if (t.isTSLiteralType(type) && t.isStringLiteral(type.literal)) {
        keys.push(type.literal.value);
      }
    });
    return keys;
  }

  return [];
}

/** A URL target stays a link; a code symbol has nowhere to link to. */
function renderLinkTag(_: string, target: string, label: string): string {
  const text = label.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(target)) {
    return text ? `[${text}](${target})` : `<${target}>`;
  }
  return text || `\`${target}\``;
}

function parsePropertyComment(
  commentValue: string,
): Omit<PropertyOptions, "required" | "nullable"> {
  // Normalize JSDoc block: strip leading `*` from each line, then collapse to a single line.
  const text = commentValue
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim())
    .filter((line) => line.length > 0)
    .join(" ")
    .trim()
    // `{@link Target}` / `{@link Target | label}` are inline tags, not block tags:
    // render them as Markdown so the unknown-tag strip below does not cut the rest.
    .replace(/\{@link(?:code|plain)?\s+([^\s|}]+)\s*\|?\s*([^}]*)\}/g, renderLinkTag);

  const result: Omit<PropertyOptions, "required" | "nullable"> = {};
  let remaining = text;

  const formatMatch = remaining.match(/@format\s+(\S+)/);
  if (formatMatch?.[1]) {
    result.format = formatMatch[1];
    remaining = remaining.replace(formatMatch[0], "").trim();
  }

  // @example value — capture until next @tag or end of string
  const exampleMatch = remaining.match(/@example\s+(.+?)(?=\s*@\w|$)/);
  if (exampleMatch?.[1]) {
    const raw = exampleMatch[1].trim();
    try {
      result.example = JSON.parse(raw);
    } catch {
      result.example = raw;
    }
    remaining = remaining.replace(exampleMatch[0], "").trim();
  }

  // Strip any remaining unrecognised @tags
  remaining = remaining.replace(/@\w+(?:\s+\S+)*/g, "").trim();

  if (remaining) {
    result.description = remaining;
  }

  return result;
}

/**
 * Property options from the JSDoc block written directly above a declaration, for
 * schemas built from the TypeScript checker, which sees the declaration's source
 * position but not Babel's attached comments. `pos` is the declaration's full start
 * (including leading trivia), as both compiler adapters report it.
 */
export function getLeadingJsDocPropertyOptions(
  sourceText: string,
  pos: number,
): Omit<PropertyOptions, "required" | "nullable"> {
  let jsDoc: string | undefined;
  let index = pos;
  while (index < sourceText.length) {
    const char = sourceText[index]!;
    if (/\s/.test(char)) {
      index++;
    } else if (sourceText.startsWith("//", index)) {
      const lineEnd = sourceText.indexOf("\n", index);
      index = lineEnd === -1 ? sourceText.length : lineEnd + 1;
    } else if (sourceText.startsWith("/*", index)) {
      const end = sourceText.indexOf("*/", index + 2);
      if (end === -1) break;
      const value = sourceText.slice(index + 2, end);
      jsDoc = value.startsWith("*") ? value : undefined;
      index = end + 2;
    } else {
      break;
    }
  }

  return jsDoc ? parsePropertyComment(jsDoc) : {};
}

const INTEGER_FORMATS = new Set(["int32", "int64"]);

/**
 * Lay the JSDoc-derived property options over the schema resolved from the type.
 * `int32` / `int64` are formats of `integer`, so a `number` property tagged with
 * either one is promoted to `integer` instead of emitting `number` + `int32`.
 */
export function mergePropertyOptions<T extends { type?: unknown }>(
  schema: T,
  options: PropertyOptions,
): T & PropertyOptions {
  const merged: T & PropertyOptions = { ...schema, ...options };
  if (merged.type === "number" && merged.format && INTEGER_FORMATS.has(merged.format)) {
    merged.type = "integer";
  }
  return merged;
}

export function getPropertyOptions(node: any): PropertyOptions {
  const options: PropertyOptions = {};

  // Comment attachment in Babel's AST is asymmetric for the three styles:
  //
  //   1. Trailing inline:  `prop: T; // comment`
  //      → comment is trailingComment of `prop` AND leadingComment of the next node.
  //        If a node has both leading CommentLine AND trailing comments, the leading
  //        CommentLine is always the previous property's trailing duplicate — ignore it.
  //
  //   2. CommentLine above:  `// comment\nprop: T;`
  //      → leadingComment only (not duplicated), trailingComments is empty.
  //
  //   3. CommentBlock (JSDoc):  `/** comment */\nprop: T;`
  //      → leadingComment of current node (preferred source), also appears as
  //        trailingComment of the previous node — so always prefer leadingComments
  //        when the comment type is CommentBlock.
  //
  // Strategy: prefer CommentBlock leading unconditionally; accept CommentLine leading
  // only when there are no trailing comments (meaning it is a real "above" comment,
  // not a Babel-duplicated artifact); fall back to a trailing comment on the line the
  // property ends on. A trailing comment on a later line is the next property's
  // (style 2 or 3), so an undocumented property must not take it.
  const leadingComment = node.leadingComments?.findLast(
    (c: { type: string }) => c.type === "CommentBlock" || !node.trailingComments?.length,
  );
  const trailingComment = node.trailingComments?.find(
    (c: { loc?: { start: { line: number } } }) => c.loc?.start.line === node.loc?.end.line,
  );
  const sourceComment = leadingComment ?? trailingComment;
  if (sourceComment) {
    Object.assign(options, parsePropertyComment(sourceComment.value));
  }

  return options;
}

const UUID_EXAMPLE = "123e4567-e89b-12d3-a456-426614174000";

// A string with a format gets an example only when the format is listed here,
// because any other value might be rejected by a format the generator cannot check.
const STRING_FORMAT_EXAMPLES: Record<string, string> = {
  date: "2023-01-01",
  "date-time": "2023-01-01T00:00:00Z",
  email: "user@example.com",
  hostname: "example.com",
  ipv4: "192.0.2.1",
  ipv6: "2001:db8::1",
  time: "12:00:00",
  uri: "https://example.com",
  url: "https://example.com",
  uuid: UUID_EXAMPLE,
};

const MAX_EXAMPLE_DEPTH = 10;

/** Looks up the schema a `$ref` points to, or returns `undefined` when it is unknown. */
export type SchemaRefResolver = (ref: string) => OpenApiSchemaLike | undefined;

/**
 * Derives an example for a parameter from its schema and name. The example always
 * satisfies the schema: it comes from the schema's `const` or `enum`, from a known
 * string `format`, or from a name-based guess that is checked against the type,
 * length, pattern and numeric bounds. When no such value can be derived, for
 * example for an unknown format or a `$ref` that cannot be resolved, the result is
 * `undefined` and the parameter should get no example.
 */
export function getExampleForParam(
  paramName: string,
  typeOrSchema: string | OpenApiSchemaLike = "string",
  resolveRef?: SchemaRefResolver,
): JsonValue | undefined {
  const schema: OpenApiSchemaLike =
    typeof typeOrSchema === "string" ? { type: typeOrSchema } : typeOrSchema;

  return createSchemaExample(paramName, schema, resolveRef, 0);
}

function createSchemaExample(
  paramName: string,
  schema: OpenApiSchemaLike,
  resolveRef: SchemaRefResolver | undefined,
  depth: number,
): JsonValue | undefined {
  if (depth > MAX_EXAMPLE_DEPTH || schema.not !== undefined) {
    return undefined;
  }

  if (typeof schema.$ref === "string") {
    const target = resolveRef?.(schema.$ref);
    return target ? createSchemaExample(paramName, target, resolveRef, depth + 1) : undefined;
  }

  if (schema.const !== undefined) {
    return schema.const;
  }

  // When the schema enumerates its allowed values, every name-based guess below is
  // invalid by construction, so the first member is the only safe choice.
  const enumValue = schema.enum?.find((value) => value !== null);
  if (enumValue !== undefined) {
    return enumValue;
  }

  const composition = getCompositionBranches(schema);
  if (composition) {
    return createCompositionExample(paramName, composition, resolveRef, depth);
  }

  const type = getSchemaType(schema);

  switch (type) {
    case "string":
      return createStringExample(paramName, schema);
    case "integer":
    case "number":
      return createNumberExample(paramName, schema, type);
    case "boolean":
      return true;
    case "array":
      return createArrayExample(paramName, schema, resolveRef, depth);
    default:
      return undefined;
  }
}

function getCompositionBranches(
  schema: OpenApiSchemaLike,
): { kind: "allOf" | "anyOf" | "oneOf"; branches: OpenApiSchemaLike[] } | undefined {
  for (const kind of ["allOf", "anyOf", "oneOf"] as const) {
    const branches = schema[kind];
    if (Array.isArray(branches)) {
      return { kind, branches: branches.filter((branch) => !isNullSchema(branch)) };
    }
  }

  return undefined;
}

function createCompositionExample(
  paramName: string,
  { kind, branches }: { kind: "allOf" | "anyOf" | "oneOf"; branches: OpenApiSchemaLike[] },
  resolveRef: SchemaRefResolver | undefined,
  depth: number,
): JsonValue | undefined {
  if (branches.length === 1) {
    return createSchemaExample(paramName, branches[0]!, resolveRef, depth + 1);
  }

  // A value that matches any branch matches `anyOf`. `allOf` and `oneOf` would need
  // the value checked against every branch, so they get no example.
  if (kind !== "anyOf") {
    return undefined;
  }

  for (const branch of branches) {
    const example = createSchemaExample(paramName, branch, resolveRef, depth + 1);
    if (example !== undefined) {
      return example;
    }
  }

  return undefined;
}

function isNullSchema(schema: OpenApiSchemaLike): boolean {
  if (schema.type === "null") {
    return true;
  }

  return (
    Array.isArray(schema.enum) &&
    schema.enum.length > 0 &&
    schema.enum.every((value) => value === null)
  );
}

function isIdName(paramName: string): boolean {
  return paramName === "id" || paramName.endsWith("Id") || paramName.endsWith("_id");
}

function guessStringByName(paramName: string): string {
  if (paramName.toLowerCase().includes("uuid")) {
    return UUID_EXAMPLE;
  }

  if (isIdName(paramName)) {
    return "123";
  }

  switch (paramName.toLowerCase()) {
    case "slug":
      return "slug";
    case "username":
      return "johndoe";
    case "email":
      return "user@example.com";
    case "name":
      return "name";
    case "date":
      return "2023-01-01";
    case "page":
      return "1";
    case "role":
      return "admin";
    default:
      return "example";
  }
}

function createStringExample(paramName: string, schema: OpenApiSchemaLike): string | undefined {
  // An encoded string such as base64 rejects the plain-text guesses below.
  if (schema.contentEncoding !== undefined) {
    return undefined;
  }

  if (typeof schema.format === "string") {
    const candidate = STRING_FORMAT_EXAMPLES[schema.format];
    return candidate !== undefined && stringFitsSchema(candidate, schema) ? candidate : undefined;
  }

  // A pattern often restricts the value to digits, as for a numeric query value parsed from a
  // string, so "1" is tried when the name-based guess does not match it.
  const candidates =
    typeof schema.pattern === "string"
      ? [guessStringByName(paramName), "1"]
      : [guessStringByName(paramName)];

  return candidates.find((candidate) => stringFitsSchema(candidate, schema));
}

function stringFitsSchema(value: string, schema: OpenApiSchemaLike): boolean {
  // Every candidate is ASCII, so its UTF-16 length equals the code point count
  // that `minLength` and `maxLength` measure.
  const { length } = value;
  if (typeof schema.minLength === "number" && length < schema.minLength) {
    return false;
  }
  if (typeof schema.maxLength === "number" && length > schema.maxLength) {
    return false;
  }
  if (typeof schema.pattern !== "string") {
    return true;
  }

  const pattern = compilePattern(schema.pattern);
  return pattern !== undefined && pattern.test(value);
}

function compilePattern(source: string): RegExp | undefined {
  for (const flags of ["u", ""]) {
    try {
      return new RegExp(source, flags);
    } catch {
      // Try the next flag set; a pattern that compiles under neither is unusable.
    }
  }

  return undefined;
}

function createNumberExample(
  paramName: string,
  schema: OpenApiSchemaLike,
  type: "integer" | "number",
): number | undefined {
  const exclusiveMinimum =
    typeof schema.exclusiveMinimum === "number"
      ? schema.exclusiveMinimum
      : schema.exclusiveMinimum === true
        ? schema.minimum
        : undefined;
  const multipleOf = typeof schema.multipleOf === "number" ? schema.multipleOf : undefined;
  const candidates = [
    isIdName(paramName) ? 123 : 1,
    1,
    schema.minimum,
    exclusiveMinimum === undefined ? undefined : Math.floor(exclusiveMinimum) + 1,
    multipleOf,
    schema.maximum,
    0,
  ];

  return candidates.find(
    (candidate): candidate is number =>
      candidate !== undefined && numberFitsSchema(candidate, schema, type),
  );
}

function numberFitsSchema(
  value: number,
  schema: OpenApiSchemaLike,
  type: "integer" | "number",
): boolean {
  if (type === "integer" && !Number.isInteger(value)) {
    return false;
  }

  const exclusiveMinimum = schema.exclusiveMinimum === true;
  const exclusiveMaximum = schema.exclusiveMaximum === true;
  if (typeof schema.minimum === "number") {
    if (exclusiveMinimum ? value <= schema.minimum : value < schema.minimum) {
      return false;
    }
  }
  if (typeof schema.maximum === "number") {
    if (exclusiveMaximum ? value >= schema.maximum : value > schema.maximum) {
      return false;
    }
  }
  if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
    return false;
  }
  if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
    return false;
  }
  if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
    return Number.isInteger(value / schema.multipleOf);
  }

  return true;
}

function createArrayExample(
  paramName: string,
  schema: OpenApiSchemaLike,
  resolveRef: SchemaRefResolver | undefined,
  depth: number,
): JsonValue[] | undefined {
  if ((schema.minItems ?? 0) > 1 || (schema.maxItems ?? 1) < 1 || schema.items === false) {
    return undefined;
  }

  const itemSchema = typeof schema.items === "object" ? schema.items : {};
  const item = createSchemaExample(paramName, itemSchema, resolveRef, depth + 1);

  return item === undefined ? undefined : [item];
}

function getSchemaType(schema: OpenApiSchemaLike): string {
  if (schema.type === undefined) {
    if (schema.properties !== undefined || schema.additionalProperties !== undefined) {
      return "object";
    }
    if (schema.items !== undefined || schema.prefixItems !== undefined) {
      return "array";
    }
  }

  return getPrimaryType(schema.type);
}

function getPrimaryType(type: OpenApiSchemaLike["type"]): string {
  if (Array.isArray(type)) {
    return type.find((entry) => entry !== "null") || type[0] || "string";
  }

  return typeof type === "string" ? type : "string";
}

export function detectContentType(bodyType: string, explicitContentType?: string): string {
  if (explicitContentType) {
    return explicitContentType;
  }

  if (
    bodyType &&
    (bodyType.toLowerCase().includes("formdata") ||
      bodyType.toLowerCase().includes("fileupload") ||
      bodyType.toLowerCase().includes("multipart"))
  ) {
    return "multipart/form-data";
  }

  return "application/json";
}

export function createFormDataSchema(body: OpenAPIDefinition): OpenAPIDefinition {
  if (!body.properties) {
    return body;
  }

  const formDataProperties: Record<string, any> = {};

  Object.entries(body.properties).forEach(([key, value]: [string, any]) => {
    if (
      value.type === "object" &&
      (key.toLowerCase().includes("file") || value.description?.toLowerCase().includes("file"))
    ) {
      formDataProperties[key] = {
        type: "string",
        contentMediaType: "application/octet-stream",
        description: value.description,
      };
    } else {
      formDataProperties[key] = value;
    }
  });

  return {
    ...body,
    properties: formDataProperties,
  };
}

export function createMultipartEncoding(
  body: OpenAPIDefinition | undefined,
): OpenApiMediaTypeDefinition["encoding"] | undefined {
  if (!body?.properties) {
    return undefined;
  }

  const encoding = Object.fromEntries(
    Object.entries(body.properties)
      .map(([name, value]) => {
        const contentType = getMultipartPartContentType(name, value);
        return contentType ? [name, { contentType }] : null;
      })
      .filter((entry): entry is [string, { contentType: string }] => entry !== null),
  );

  return Object.keys(encoding).length > 0 ? encoding : undefined;
}

function getMultipartPartContentType(
  propertyName: string,
  value: OpenAPIDefinition,
): string | undefined {
  const mediaTypes = getMultipartPartContentMediaTypes(value);
  if (mediaTypes.length > 0) {
    return mediaTypes.join(", ");
  }

  if (typeof value.contentMediaType === "string") {
    return value.contentMediaType;
  }

  if (value.type === "string" && value.format === "binary") {
    return "application/octet-stream";
  }

  if (value.type === "array" && value.items && typeof value.items === "object") {
    return getMultipartPartContentType(propertyName, value.items);
  }

  if (
    value.type === "object" &&
    (propertyName.toLowerCase().includes("file") ||
      value.description?.toLowerCase().includes("file"))
  ) {
    return "application/octet-stream";
  }

  return undefined;
}

function getMultipartPartContentMediaTypes(value: OpenAPIDefinition): string[] {
  const mediaTypes = value["x-contentMediaTypes"];
  if (Array.isArray(mediaTypes)) {
    return mediaTypes.filter((mediaType): mediaType is string => typeof mediaType === "string");
  }

  if (value.type === "array" && value.items && typeof value.items === "object") {
    return getMultipartPartContentMediaTypes(value.items);
  }

  return [];
}

export function isDateString(node: any): boolean {
  if (t.isStringLiteral(node)) {
    const dateRegex = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z)?$/;
    return dateRegex.test(node.value);
  }
  return false;
}

export function isDateObject(node: any): boolean {
  return t.isNewExpression(node) && t.isIdentifier(node.callee, { name: "Date" });
}

export function isDateNode(node: any): boolean {
  return isDateString(node) || isDateObject(node);
}

/**
 * The name of an interface / type literal member key: `id`, `"x-api-key"` or `1`.
 * Computed keys (`[key]`) have no static name.
 */
export function getPropertyKeyName(member: { key?: unknown; computed?: boolean }): string | null {
  const key = member.key as t.Node | undefined;
  if (!key || member.computed) return null;
  if (t.isIdentifier(key)) return key.name;
  if (t.isStringLiteral(key)) return key.value;
  if (t.isNumericLiteral(key)) return String(key.value);
  return null;
}

/**
 * A component key for a type expression. Keys must match `^[a-zA-Z0-9.\-_]+$`, so an
 * instantiated generic such as `Page<TUser>` becomes `Page_TUser_` and `Page<User[]>`
 * becomes `Page_UserArray_`. Plain names are returned unchanged.
 */
export function toSchemaComponentName(typeExpression: string): string {
  return typeExpression
    .replace(/\s+/g, "")
    .replace(/\[\]/g, "Array")
    .replace(/[^a-zA-Z0-9.\-_]/g, "_");
}
