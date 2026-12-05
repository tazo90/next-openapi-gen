import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { toJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getOpenApiVersionProcessor } from "@workspace/openapi-core/openapi/version-processor.js";
import { ValibotSchemaConverter } from "@workspace/openapi-core/schema/valibot/valibot-converter.js";
import type { OpenApiSchema } from "@workspace/openapi-core/shared/types.js";

/**
 * Differential test: each source string is both evaluated with real Valibot and converted
 * from its AST. `@valibot/to-json-schema` describes the evaluated schema; the converter's
 * OpenAPI 3.1 output must match it once representation-only differences are normalized.
 */
const CORPUS: Record<string, string> = {
  string: "v.string()",
  number: "v.number()",
  boolean: "v.boolean()",
  null: "v.null()",
  unknown: "v.unknown()",
  never: "v.never()",
  email: "v.pipe(v.string(), v.email())",
  rfcEmail: "v.pipe(v.string(), v.rfcEmail())",
  url: "v.pipe(v.string(), v.url())",
  uuid: "v.pipe(v.string(), v.uuid())",
  isoDate: "v.pipe(v.string(), v.isoDate())",
  isoTimestamp: "v.pipe(v.string(), v.isoTimestamp())",
  isoTime: "v.pipe(v.string(), v.isoTime())",
  ipv4: "v.pipe(v.string(), v.ipv4())",
  ipv6: "v.pipe(v.string(), v.ipv6())",
  base64: "v.pipe(v.string(), v.base64())",
  slug: "v.pipe(v.string(), v.slug())",
  digits: "v.pipe(v.string(), v.digits())",
  hexColor: "v.pipe(v.string(), v.hexColor())",
  ulid: "v.pipe(v.string(), v.ulid())",
  nanoid: "v.pipe(v.string(), v.nanoid())",
  cuid2: "v.pipe(v.string(), v.cuid2())",
  regex: "v.pipe(v.string(), v.regex(/^[a-z]+$/))",
  startsWith: 'v.pipe(v.string(), v.startsWith("sk_"))',
  endsWith: 'v.pipe(v.string(), v.endsWith(".png"))',
  includes: 'v.pipe(v.string(), v.includes("@"))',
  stringLengths: "v.pipe(v.string(), v.minLength(2), v.maxLength(10))",
  exactLength: "v.pipe(v.string(), v.length(4))",
  nonEmptyString: "v.pipe(v.string(), v.nonEmpty())",
  nonEmptyArray: "v.pipe(v.array(v.string()), v.nonEmpty())",
  arrayLengths: "v.pipe(v.array(v.number()), v.minLength(1), v.maxLength(5))",
  numberBounds: "v.pipe(v.number(), v.minValue(0), v.maxValue(100))",
  exclusiveBounds: "v.pipe(v.number(), v.gtValue(0), v.ltValue(1))",
  integer: "v.pipe(v.number(), v.integer())",
  safeInteger: "v.pipe(v.number(), v.safeInteger())",
  multipleOf: "v.pipe(v.number(), v.multipleOf(5))",
  value: 'v.pipe(v.string(), v.value("fixed"))',
  description: 'v.pipe(v.string(), v.description("A name"))',
  title: 'v.pipe(v.string(), v.title("Name"))',
  examples: 'v.pipe(v.string(), v.examples(["a", "b"]))',
  metadata: 'v.pipe(v.string(), v.metadata({ title: "T", description: "D", examples: ["x"] }))',
  nestedPipe: "v.pipe(v.pipe(v.string(), v.email()), v.minLength(1))",
  literalString: 'v.literal("draft")',
  literalNumber: "v.literal(42)",
  literalBoolean: "v.literal(true)",
  picklist: 'v.picklist(["a", "b", "c"])',
  numericPicklist: "v.picklist([1, 2, 3])",
  enum: 'v.enum({ Active: "active", Inactive: "inactive" })',
  object: "v.object({ id: v.string(), count: v.optional(v.number()) })",
  objectDefaults: 'v.object({ role: v.optional(v.picklist(["a", "b"]), "a") })',
  strictObject: "v.strictObject({ id: v.string() })",
  looseObject: "v.looseObject({ id: v.string() })",
  objectWithRest: "v.objectWithRest({ id: v.string() }, v.number())",
  nullable: "v.nullable(v.string())",
  nullish: "v.object({ note: v.nullish(v.string()) })",
  exactOptional: "v.object({ note: v.exactOptional(v.string()) })",
  array: "v.array(v.object({ id: v.string() }))",
  record: "v.record(v.string(), v.number())",
  tuple: "v.tuple([v.string(), v.number()])",
  looseTuple: "v.looseTuple([v.string()])",
  strictTuple: "v.strictTuple([v.string(), v.boolean()])",
  tupleWithRest: "v.tupleWithRest([v.string()], v.number())",
  union: "v.union([v.string(), v.number()])",
  objectUnion: "v.union([v.object({ a: v.string() }), v.object({ b: v.number() })])",
  variant:
    'v.variant("kind", [v.object({ kind: v.literal("a"), a: v.string() }), v.object({ kind: v.literal("b") })])',
  intersect: "v.intersect([v.object({ a: v.string() }), v.object({ b: v.number() })])",
  pick: 'v.pick(v.object({ a: v.string(), b: v.number(), c: v.boolean() }), ["a", "c"])',
  omit: 'v.omit(v.object({ a: v.string(), b: v.number() }), ["b"])',
  partial: "v.partial(v.object({ a: v.string(), b: v.number() }))",
  partialKeys: 'v.partial(v.object({ a: v.string(), b: v.number() }), ["a"])',
  entries: "v.pipe(v.record(v.string(), v.string()), v.minEntries(1), v.maxEntries(3))",
  asyncObject: "v.objectAsync({ id: v.string() })",
};

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Erases differences that are representation choices rather than different meanings. */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (!isObject(value)) {
    return value;
  }

  const schema: JsonObject = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, normalize(entry)]),
  );

  // `const: x` and `enum: [x]` are equivalent; a literal or enum implies its own type.
  if ("const" in schema) {
    schema.enum = [schema.const];
    delete schema.const;
  }
  if (Array.isArray(schema.enum)) {
    delete schema.type;
  }
  // `type: ["string", "null"]` is the folded form of `anyOf: [{ type: "string" }, { type: "null" }]`.
  if (Array.isArray(schema.type) && schema.type.includes("null")) {
    const { type, ...rest } = schema;
    const nonNull = (type as string[]).filter((entry) => entry !== "null");
    return {
      anyOf: [
        normalize({ ...rest, type: nonNull.length === 1 ? nonNull[0] : nonNull }),
        { type: "null" },
      ],
    };
  }
  if (Array.isArray(schema.required) && schema.required.length === 0) {
    delete schema.required;
  }
  // Record keys are always strings in JSON.
  if (isObject(schema.propertyNames) && schema.propertyNames.type === "string") {
    delete schema.propertyNames;
  }
  // The converter also emits the OpenAPI discriminator for v.variant().
  if (Array.isArray(schema.oneOf)) {
    delete schema.discriminator;
    delete schema.type;
  }
  // `items: false` already bounds a tuple; the converter adds `maxItems` for OpenAPI 3.0.
  if (schema.items === false) {
    delete schema.maxItems;
  }
  return schema;
}

describe("Valibot converter against @valibot/to-json-schema", () => {
  let root: string;
  let converter: ValibotSchemaConverter;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "valibot-oracle-"));
    const source = [
      'import * as v from "valibot";',
      ...Object.entries(CORPUS).map(
        ([name, expression]) => `export const ${name}Case = ${expression};`,
      ),
    ].join("\n");
    fs.writeFileSync(path.join(root, "schemas.ts"), source);
    converter = new ValibotSchemaConverter(root);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each(Object.entries(CORPUS))("%s", (name, expression) => {
    // oxlint-disable-next-line typescript/no-implied-eval -- evaluates the corpus with real Valibot.
    const evaluated = new Function("v", `return (${expression});`)(v) as v.GenericSchema;
    const expected = toJsonSchema(evaluated, { target: "draft-2020-12", errorMode: "throw" });
    delete expected.$schema;

    const converted = converter.resolveSchema(`${name}Case`, "body");
    expect(converted).not.toBeNull();
    const document = getOpenApiVersionProcessor("3.1").finalize({
      openapi: "3.1.0",
      info: { title: "oracle", version: "1.0.0" },
      paths: {},
      components: { schemas: { Case: converted as OpenApiSchema } },
    });

    expect(normalize(document.components?.schemas?.Case)).toEqual(normalize(expected));
  });
});
