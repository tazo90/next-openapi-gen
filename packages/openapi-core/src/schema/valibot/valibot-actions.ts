import * as t from "@babel/types";

import type { JsonValue } from "../../shared/json.js";
import { escapeRegExp } from "../../shared/strings.js";
import type { OpenApiSchema } from "../../shared/types.js";
import { applyZodStringFormat } from "../zod/string-formats.js";

/** Hooks the converter provides so actions can read their (static) arguments. */
export type ValibotActionContext = {
  /** Statically evaluates an argument; `undefined` when it cannot be resolved. */
  resolveStatic: (node: t.Node | undefined) => unknown;
  /** Reports an action whose argument could not be resolved statically. */
  reportUnresolvedArgument: (actionName: string) => void;
  /** Reports a pipe item that is not a known Valibot action. */
  reportUnknownAction: (actionName: string) => void;
};

/**
 * Pipe items that change the output type. In input mode they end the part of the pipe that
 * describes the accepted payload; in output mode they replace the schema built so far.
 */
export const VALIBOT_TRANSFORMATIONS: ReadonlySet<string> = new Set([
  "await",
  "findItem",
  "mapItems",
  "parseBoolean",
  "parseJson",
  "rawTransform",
  "reduceItems",
  "stringifyJson",
  "toBigint",
  "toBoolean",
  "toDate",
  "toNumber",
  "toString",
  "transform",
]);

/** Validations and value-preserving transformations OpenAPI cannot express. */
const NOOP_ACTIONS: ReadonlySet<string> = new Set([
  "args",
  "brand",
  "bytes",
  "check",
  "checkItems",
  "codePoints",
  "creditCard",
  "emoji",
  "everyItem",
  "excludes",
  "filterItems",
  "finite",
  "flavor",
  "forward",
  "graphemes",
  "guard",
  "hash",
  "isbn",
  "maxBytes",
  "maxCodePoints",
  "maxGraphemes",
  "maxSize",
  "maxWords",
  "mimeType",
  "minBytes",
  "minCodePoints",
  "minGraphemes",
  "minSize",
  "minWords",
  "nonTrimmed",
  "normalize",
  "notBytes",
  "notCodePoints",
  "notEntries",
  "notGraphemes",
  "notLength",
  "notSize",
  "notValue",
  "notValues",
  "notWords",
  "partialCheck",
  "rawCheck",
  "readonly",
  "returns",
  "size",
  "someItem",
  "sortItems",
  "toCamelCase",
  "toKebabCase",
  "toLowerCase",
  "toMaxValue",
  "toMinValue",
  "toPascalCase",
  "toSnakeCase",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
  "trimmed",
  "words",
]);

/** Regex-backed Valibot actions, using the source of Valibot's own regex. */
const PATTERN_ACTIONS: Readonly<Record<string, string>> = {
  bic: "^[A-Z]{6}(?!00)[\\dA-Z]{2}(?:[\\dA-Z]{3})?$",
  cuid2: "^[a-z][\\da-z]*$",
  decimal: "^[+-]?(?:\\d*\\.)?\\d+$",
  digits: "^\\d+$",
  hexColor: "^#(?:[\\da-fA-F]{3,4}|[\\da-fA-F]{6}|[\\da-fA-F]{8})$",
  hexadecimal: "^(?:0[hHxX])?[\\da-fA-F]+$",
  imei: "^\\d{15}$|^\\d{2}-\\d{6}-\\d{6}-\\d$",
  isoWeek: "^\\d{4}-W(?:0[1-9]|[1-4]\\d|5[0-3])$",
  isrc: "^(?:[A-Z]{2}[A-Z\\d]{3}\\d{7}|[A-Z]{2}-[A-Z\\d]{3}-\\d{2}-\\d{5})$",
  ksuid: "^[a-zA-Z0-9]{27}$",
  nanoid: "^[\\w-]+$",
  octal: "^(?:0[oO])?[0-7]+$",
  slug: "^[\\da-z]+(?:[-_][\\da-z]+)*$",
  ulid: "^[0-7][\\da-hjkmnp-tv-zA-HJKMNP-TV-Z]{25}$",
};

const FORMAT_ACTIONS: Readonly<Record<string, string>> = {
  email: "email",
  ip: "ip",
  ipv4: "ipv4",
  ipv6: "ipv6",
  isoDate: "iso.date",
  isoDateTime: "iso.datetime",
  isoDateTimeSecond: "iso.datetime",
  isoTime: "iso.time",
  isoTimeSecond: "iso.time",
  isoTimestamp: "iso.datetime",
  rfcEmail: "email",
  url: "url",
  uuid: "uuid",
};

const OTHER_ACTIONS: ReadonlySet<string> = new Set([
  "base64",
  "description",
  "empty",
  "endsWith",
  "entries",
  "examples",
  "gtValue",
  "includes",
  "integer",
  "jwsCompact",
  "length",
  "ltValue",
  "mac",
  "mac48",
  "mac64",
  "maxEntries",
  "maxLength",
  "maxValue",
  "metadata",
  "minEntries",
  "minLength",
  "minValue",
  "multipleOf",
  "nonEmpty",
  "regex",
  "safeInteger",
  "startsWith",
  "title",
  "value",
  "values",
]);

/** Every pipe item name the converter understands (actions and transformations). */
export function isKnownValibotPipeItem(name: string): boolean {
  return (
    VALIBOT_TRANSFORMATIONS.has(name) ||
    NOOP_ACTIONS.has(name) ||
    OTHER_ACTIONS.has(name) ||
    name in PATTERN_ACTIONS ||
    name in FORMAT_ACTIONS
  );
}

const JWS_COMPACT_PATTERN =
  "^(?:[\\w-]{2,3}|(?:[\\w-][\\w-][\\w-][\\w-])+(?:[\\w-]{2,3})?)\\.(?:[\\w-]{2,3}|(?:[\\w-][\\w-][\\w-][\\w-])+(?:[\\w-]{2,3})?)?\\.(?:[\\w-]{2,3}|(?:[\\w-][\\w-][\\w-][\\w-])+(?:[\\w-]{2,3})?)?$";
const MAC48_PATTERN =
  "^(?:[\\da-fA-F]{2}:){5}[\\da-fA-F]{2}$|^(?:[\\da-fA-F]{2}-){5}[\\da-fA-F]{2}$|^(?:[\\da-fA-F]{4}\\.){2}[\\da-fA-F]{4}$";
const MAC64_PATTERN =
  "^(?:[\\da-fA-F]{2}:){7}[\\da-fA-F]{2}$|^(?:[\\da-fA-F]{2}-){7}[\\da-fA-F]{2}$|^(?:[\\da-fA-F]{4}\\.){3}[\\da-fA-F]{4}$|^(?:[\\da-fA-F]{4}:){3}[\\da-fA-F]{4}$";

/**
 * Applies one Valibot validation or metadata action to `schema`, mirroring
 * `@valibot/to-json-schema` where OpenAPI can express the action.
 */
export function applyValibotAction(
  name: string,
  node: t.CallExpression,
  schema: OpenApiSchema,
  context: ValibotActionContext,
): OpenApiSchema {
  const firstArgument = node.arguments[0];
  const isArray = schema.type === "array";

  const readNumber = (): number | undefined => {
    const value = context.resolveStatic(firstArgument);
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    context.reportUnresolvedArgument(name);
    return undefined;
  };

  const readString = (): string | undefined => {
    const value = context.resolveStatic(firstArgument);
    if (typeof value === "string") {
      return value;
    }
    context.reportUnresolvedArgument(name);
    return undefined;
  };

  const setPattern = (pattern: string): void => {
    // JSON Schema has a single `pattern`; the first regex-backed action wins, as in to-json-schema.
    if (!schema.pattern) {
      schema.pattern = pattern;
    }
  };

  const pattern = PATTERN_ACTIONS[name];
  if (pattern) {
    setPattern(pattern);
    return schema;
  }

  const format = FORMAT_ACTIONS[name];
  if (format) {
    return applyZodStringFormat(schema, format);
  }

  if (NOOP_ACTIONS.has(name)) {
    return schema;
  }

  switch (name) {
    case "base64":
      schema.contentEncoding = "base64";
      return schema;
    case "jwsCompact":
      setPattern(JWS_COMPACT_PATTERN);
      return schema;
    case "mac":
      setPattern(`${MAC48_PATTERN}|${MAC64_PATTERN}`);
      return schema;
    case "mac48":
      setPattern(MAC48_PATTERN);
      return schema;
    case "mac64":
      setPattern(MAC64_PATTERN);
      return schema;
    case "regex": {
      if (firstArgument && t.isRegExpLiteral(firstArgument)) {
        setPattern(firstArgument.pattern);
      } else {
        context.reportUnresolvedArgument(name);
      }
      return schema;
    }
    case "startsWith": {
      const value = readString();
      if (value !== undefined) setPattern(`^${escapeRegExp(value)}`);
      return schema;
    }
    case "endsWith": {
      const value = readString();
      if (value !== undefined) setPattern(`${escapeRegExp(value)}$`);
      return schema;
    }
    case "includes": {
      if (isArray) return schema;
      const value = readString();
      if (value !== undefined) setPattern(escapeRegExp(value));
      return schema;
    }
    case "minLength": {
      const value = readNumber();
      if (value !== undefined) schema[isArray ? "minItems" : "minLength"] = value;
      return schema;
    }
    case "maxLength": {
      const value = readNumber();
      if (value !== undefined) schema[isArray ? "maxItems" : "maxLength"] = value;
      return schema;
    }
    case "length": {
      const value = readNumber();
      if (value !== undefined) {
        schema[isArray ? "minItems" : "minLength"] = value;
        schema[isArray ? "maxItems" : "maxLength"] = value;
      }
      return schema;
    }
    case "nonEmpty":
      schema[isArray ? "minItems" : "minLength"] = 1;
      return schema;
    case "empty":
      schema[isArray ? "maxItems" : "maxLength"] = 0;
      return schema;
    case "minEntries": {
      const value = readNumber();
      if (value !== undefined) schema.minProperties = value;
      return schema;
    }
    case "maxEntries": {
      const value = readNumber();
      if (value !== undefined) schema.maxProperties = value;
      return schema;
    }
    case "entries": {
      const value = readNumber();
      if (value !== undefined) {
        schema.minProperties = value;
        schema.maxProperties = value;
      }
      return schema;
    }
    case "minValue":
    case "maxValue":
    case "gtValue":
    case "ltValue": {
      // Dates and bigints are valid requirements too, but have no numeric JSON Schema bound.
      const value = context.resolveStatic(firstArgument);
      if (typeof value !== "number" || !Number.isFinite(value)) {
        if (value === undefined) context.reportUnresolvedArgument(name);
        return schema;
      }
      const keyword = {
        minValue: "minimum",
        maxValue: "maximum",
        gtValue: "exclusiveMinimum",
        ltValue: "exclusiveMaximum",
      }[name];
      schema[keyword] = value;
      return schema;
    }
    case "multipleOf": {
      const value = readNumber();
      if (value !== undefined) schema.multipleOf = value;
      return schema;
    }
    case "integer":
      schema.type = "integer";
      return schema;
    case "safeInteger":
      schema.type = "integer";
      schema.minimum = Number.MIN_SAFE_INTEGER;
      schema.maximum = Number.MAX_SAFE_INTEGER;
      return schema;
    case "value": {
      const value = context.resolveStatic(firstArgument);
      if (isEnumValue(value)) {
        schema.enum = [value];
      } else {
        context.reportUnresolvedArgument(name);
      }
      return schema;
    }
    case "values": {
      const value = context.resolveStatic(firstArgument);
      if (Array.isArray(value) && value.every(isEnumValue)) {
        schema.enum = value;
      } else {
        context.reportUnresolvedArgument(name);
      }
      return schema;
    }
    case "description": {
      const value = readString();
      if (value !== undefined) schema.description = value;
      return schema;
    }
    case "title": {
      const value = readString();
      if (value !== undefined) schema.title = value;
      return schema;
    }
    case "examples": {
      const value = context.resolveStatic(firstArgument);
      if (Array.isArray(value)) {
        schema.examples = [...(Array.isArray(schema.examples) ? schema.examples : []), ...value];
      } else {
        context.reportUnresolvedArgument(name);
      }
      return schema;
    }
    case "metadata": {
      const value = context.resolveStatic(firstArgument);
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        context.reportUnresolvedArgument(name);
        return schema;
      }
      const { examples, ...rest } = value as Record<string, JsonValue>;
      Object.assign(schema, rest);
      if (Array.isArray(examples)) {
        schema.examples = [...(Array.isArray(schema.examples) ? schema.examples : []), ...examples];
      }
      return schema;
    }
    default:
      context.reportUnknownAction(name);
      return schema;
  }
}

/**
 * The output schema after a type-changing transformation. Arbitrary `v.transform(fn)` output
 * is unknown statically, except for the `Number`/`String`/`Boolean` constructors.
 */
export function applyValibotTransformation(
  name: string,
  node: t.CallExpression,
  schema: OpenApiSchema,
): OpenApiSchema {
  const keep = pickAnnotations(schema);
  switch (name) {
    case "toNumber":
      return { ...keep, type: "number" };
    case "toString":
    case "stringifyJson":
      return { ...keep, type: "string" };
    case "toBoolean":
    case "parseBoolean":
      return { ...keep, type: "boolean" };
    case "toDate":
      return { ...keep, type: "string", format: "date-time" };
    case "toBigint":
      return { ...keep, type: "integer", format: "int64" };
    case "mapItems":
      return { ...keep, type: "array", items: {} };
    case "transform": {
      const transformer = node.arguments[0];
      if (t.isIdentifier(transformer)) {
        const type = { Number: "number", String: "string", Boolean: "boolean" }[transformer.name];
        if (type) return { ...keep, type };
      }
      return keep;
    }
    default:
      return keep;
  }
}

function pickAnnotations(schema: OpenApiSchema): OpenApiSchema {
  const annotations: OpenApiSchema = {};
  if (schema.title !== undefined) annotations.title = schema.title;
  if (schema.description !== undefined) annotations.description = schema.description;
  return annotations;
}

function isEnumValue(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}
