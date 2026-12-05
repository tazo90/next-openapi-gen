import * as t from "@babel/types";

import type {
  ContentType,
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

export function getPropertyOptions(node: any, contentType: ContentType): PropertyOptions {
  const isOptional = !!node.optional;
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

  if (contentType === "body") {
    options.nullable = isOptional;
  }

  return options;
}

export function getExampleForParam(
  paramName: string,
  typeOrSchema: string | OpenApiSchemaLike = "string",
): any {
  const schema: OpenApiSchemaLike =
    typeof typeOrSchema === "string" ? { type: typeOrSchema } : typeOrSchema;
  const type = getPrimaryType(schema.type);
  const format = typeof schema.format === "string" ? schema.format : undefined;

  // A synthesized example has to satisfy the schema it documents. When the schema
  // enumerates its allowed values, every name-based guess below is invalid by
  // construction, so the first member is the only safe choice.
  if (schema.enum && schema.enum.length > 0) {
    return schema.enum[0];
  }

  if (format === "uuid" || paramName.toLowerCase().includes("uuid")) {
    return "123e4567-e89b-12d3-a456-426614174000";
  }

  if (paramName === "id" || paramName.endsWith("Id") || paramName.endsWith("_id")) {
    return type === "string" ? "123" : 123;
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
      return 1;
    case "role":
      return "admin";
    default:
      if (type === "string") return "example";
      if (type === "number" || type === "integer") return 1;
      if (type === "boolean") return true;
      return "example";
  }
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
