import path from "node:path";

import type { OpenApiDocument } from "next-openapi-gen";
import { beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

/**
 * Differential test: every schema in the `zod-oracle` fixture's `src/schemas/cases.ts` is
 * converted by the generator (request body = input, 200 response = output, OpenAPI 3.1) and by
 * Zod 4's own `z.toJSONSchema` (`io: "input"` / `io: "output"`). After normalizing the
 * differences listed under "Intended differences" below, both must agree.
 *
 * Objects are compared per top-level property (`Case.prop`) plus the object envelope (`Case`:
 * `required`, `additionalProperties`, ...), so one fix flips one entry.
 *
 * - INTENDED: cases that are not compared, with the reason the generator differs on purpose.
 * - KNOWN_MISMATCHES: generator bugs, run as `it.fails`; the fix PR removes its entries.
 *   Keys are `Case[.prop] (input|output)`, or without the mode for both.
 */

type Mode = "input" | "output";
type JsonSchema = Record<string, unknown>;

const fixturePath = getProjectFixturePath("next", "app-router", "zod-oracle");
const modes = ["input", "output"] as const satisfies readonly Mode[];

// Intended differences that are not compared at all.
const INTENDED: Record<string, string> = {
  "Dates.d":
    "z.date() is documented as its JSON wire format (`string`/`date-time`); Zod calls it unrepresentable",
  "Dates.coerced":
    "z.coerce.date() is documented as `string`/`date-time`; Zod calls it unrepresentable",
  "Dates.isoTime": "z.iso.time() gets `format: time`; Zod emits only its regex",
  "Formats.int32": "z.int32() gets the OpenAPI `format: int32`; Zod emits min/max bounds instead",
  "Formats.big": "z.bigint() gets `integer`/`int64`; Zod calls it unrepresentable",
  "Records.m": "z.map() is documented as an object keyed by strings; Zod calls it unrepresentable",
};

// Generator bugs found by this oracle.
const DEFAULT_REQUIRED_IN_INPUT =
  "request bodies mark `.default()` / `.catch()` fields required; Zod input makes them optional (summary 1.4)";
const PARTIAL_FALLBACK =
  "`Disc.options[0].partial()` silently falls back to `{ type: object }` (summary 1.5)";
const KNOWN_MISMATCHES: Record<string, string> = {
  "OptionalFields (input)": DEFAULT_REQUIRED_IN_INPUT,
  "OptionalFields (output)":
    "`.optional().default(x)` is left out of `required` in responses, although the parsed output always has it (summary 1.4)",
  "Defaulted (input)": DEFAULT_REQUIRED_IN_INPUT,
  "Bounds (input)": DEFAULT_REQUIRED_IN_INPUT,
  "Transforms.p (input)":
    "`.pipe(z.coerce.number())` request input is documented as the pipe output (`number`) instead of the input (`string`) (summary 1.4)",
  "Transforms.t (output)":
    "`.transform()` response output is documented as the input type (`string`); Zod says the output is unknown (summary 1.4)",
  "AnyUnknown.v":
    "`z.void()` is emitted as `type: null`; it means `undefined` and has no JSON Schema",
  PartialOption: PARTIAL_FALLBACK,
  "PartialOption.kind": PARTIAL_FALLBACK,
  "PartialOption.x": PARTIAL_FALLBACK,
  "Tuple.tr": "`z.tuple([a], rest)` drops the rest element and closes the tuple (summary 1.9)",
  "Records.rk":
    "`z.record(z.enum([...]), v)` is exhaustive in Zod 4 (`required: [keys]`); the generator leaves the keys optional",
  "Formats.cuid": "z.cuid() uses Zod 3's cuid regex instead of Zod 4's",
  "Formats.b64":
    "z.base64() drops Zod's base64 `pattern` (Zod also adds a non-standard `format: base64`)",
  "Bounds.gt": "`.gt()` / `.lt()` are unknown and the bounds are dropped (summary 1.9)",
  "Bounds.gte": "`.gte()` / `.lte()` are unknown and the bounds are dropped (summary 1.9)",
  "Bounds.neg": "negative `.default(-1)` is dropped (summary 1.9)",
  "EnumOps.ex": "`.exclude()` on enums is unsupported (summary 1.9)",
  "EnumOps.ext": "`.extract()` on enums is unsupported",
};

/**
 * Case names and the top-level properties compared one by one. Tests are declared before the
 * corpus is imported, so this mirrors `cases.ts`; the coverage test keeps it in sync.
 */
const CASE_PROPERTIES: Record<string, string[]> = {
  AnyUnknown: ["a", "u", "n", "nev", "v"],
  Bounds: ["gt", "gte", "neg", "nonneg"],
  Brand: ["id"],
  Catchall: ["a"],
  Category: ["name", "children"],
  Dates: ["d", "iso", "isoDate", "isoTime", "dur", "coerced"],
  Defaulted: ["list", "obj", "flag"],
  Described: ["a", "b", "c"],
  Disc: [],
  EnumOps: ["ex", "ext"],
  Enums: ["e", "lit", "lits", "num"],
  Extended: ["a", "g"],
  Formats: ["email", "url", "uuid", "cuid", "ipv4", "b64", "int32", "big", "sw", "len"],
  Inter: ["a", "b"],
  Loose: ["a"],
  NativeEnum: ["c", "c2"],
  NullableObj: [],
  OptionalFields: ["a", "b", "c", "d", "e", "f"],
  PartialOption: ["kind", "x"],
  Readonly: ["tags", "o"],
  Records: ["r", "rk", "pr", "m"],
  Refine: ["pw", "n", "arr", "s"],
  Strictness: ["a"],
  Templ: ["tl"],
  Transforms: ["t", "p", "num", "pre"],
  Tuple: ["t", "tr"],
  UnionObjects: [],
  UnionPlain: ["v"],
};
const CASE_NAMES = Object.keys(CASE_PROPERTIES);

function comparisonKeysFor(name: string) {
  return [name, ...(CASE_PROPERTIES[name] ?? []).map((property) => `${name}.${property}`)];
}

type ComparisonCase = { name: string; mode: Mode; key: string; bug: string | undefined };

// Intended differences are documented in INTENDED and not compared.
const COMPARISONS: ComparisonCase[] = CASE_NAMES.flatMap((name) =>
  modes.flatMap((mode) =>
    comparisonKeysFor(name)
      .filter((key) => !INTENDED[key])
      .map((key) => ({
        name,
        mode,
        key,
        bug: KNOWN_MISMATCHES[`${key} (${mode})`] ?? KNOWN_MISMATCHES[key],
      })),
  ),
);

describe("Zod conversion agrees with z.toJSONSchema", () => {
  let spec: OpenApiDocument;
  let cases: Record<string, unknown>;

  beforeAll(async () => {
    const generated = generateFixtureSpec({ fixturePath, openapiVersion: "3.1" });
    spec = generated.spec;
    generated.project.cleanup();
    cases = (await import(path.join(fixturePath, "src", "schemas", "cases.ts"))) as Record<
      string,
      unknown
    >;
  });

  it("covers every exported schema with a route and lists only existing comparisons", ({
    expect,
  }) => {
    const schemaNames = Object.keys(cases).filter((name) => cases[name] instanceof z.ZodType);
    const routeNames = Object.keys(spec.paths ?? {}).map((routePath) => routePath.slice(1));

    expect(routeNames.toSorted()).toEqual(schemaNames.map((name) => name.toLowerCase()).toSorted());

    const comparisonKeys = new Set(
      schemaNames.flatMap((name) =>
        modes.flatMap((mode) =>
          compareCase(spec, cases, name, mode).map((comparison) => comparison.key),
        ),
      ),
    );
    const stale = [...Object.keys(INTENDED), ...Object.keys(KNOWN_MISMATCHES)].filter(
      (key) => !comparisonKeys.has(key.replace(/ \((input|output)\)$/, "")),
    );

    expect(stale, "INTENDED/KNOWN_MISMATCHES list comparisons that no longer exist").toEqual([]);

    const zodProperties = Object.fromEntries(
      schemaNames.map((name) => {
        const schema = zodJsonSchema(cases[name] as z.ZodType, "input");
        return [name, Object.keys((schema.properties as JsonSchema | undefined) ?? {})];
      }),
    );

    expect(CASE_PROPERTIES, "CASE_PROPERTIES must mirror cases.ts").toEqual(zodProperties);
  });

  it.each(COMPARISONS.filter((comparison) => !comparison.bug))(
    "$key ($mode)",
    ({ name, mode, key }) => {
      const comparison = compareCase(spec, cases, name, mode).find((c) => c.key === key);

      expect(comparison?.generator, `${key} (${mode}): generator vs z.toJSONSchema`).toEqual(
        comparison?.zod,
      );
    },
  );

  it.fails.each(COMPARISONS.filter((comparison) => comparison.bug))(
    "$key ($mode) — known mismatch: $bug",
    ({ name, mode, key }) => {
      const comparison = compareCase(spec, cases, name, mode).find((c) => c.key === key);

      expect(comparison?.generator, `${key} (${mode}): generator vs z.toJSONSchema`).toEqual(
        comparison?.zod,
      );
    },
  );
});

type Comparison = { key: string; generator: unknown; zod: unknown };

function compareCase(
  spec: OpenApiDocument,
  cases: Record<string, unknown>,
  name: string,
  mode: Mode,
): Comparison[] {
  const operation = spec.paths?.[`/${name.toLowerCase()}`]?.post;
  const generatorRaw =
    mode === "input"
      ? getPath(operation, ["requestBody", "content", "application/json", "schema"])
      : getPath(operation, ["responses", "200", "content", "application/json", "schema"]);
  const components = (spec.components?.schemas ?? {}) as Record<string, unknown>;

  const generator = normalize(
    inlineRefs(generatorRaw, (ref) =>
      ref.startsWith("#/components/schemas/")
        ? components[ref.slice("#/components/schemas/".length)]
        : undefined,
    ),
  );
  const zodRaw = zodJsonSchema(cases[name] as z.ZodType, mode);
  const zod = normalize(
    inlineRefs(zodRaw, (ref) => {
      if (ref === "#") return zodRaw;
      if (ref.startsWith("#/$defs/")) return (zodRaw.$defs as JsonSchema)[ref.slice(8)];
      return undefined;
    }),
  );

  const comparisons: Comparison[] = [
    { key: name, generator: envelope(generator), zod: envelope(zod) },
  ];

  for (const property of CASE_PROPERTIES[name] ?? []) {
    comparisons.push({
      key: `${name}.${property}`,
      generator: getPath(generator, ["properties", property]),
      zod: getPath(zod, ["properties", property]),
    });
  }

  return comparisons;
}

function zodJsonSchema(schema: z.ZodType, mode: Mode): JsonSchema {
  return z.toJSONSchema(schema, {
    io: mode,
    target: "draft-2020-12",
    unrepresentable: "any",
    cycles: "ref",
    reused: "inline",
    override: (context) => {
      // oxlint-disable-next-line eslint/no-underscore-dangle -- `_zod.def` is how Zod 4 exposes a schema's definition to `override`
      const def = context.zodSchema._zod.def as { type?: string; catchall?: unknown };

      // Intended: Zod closes plain (strip) objects in output mode; the generator documents
      // the object without closing it. Strict objects still compare `additionalProperties`.
      if (mode === "output" && def.type === "object" && def.catchall === undefined) {
        delete context.jsonSchema.additionalProperties;
      }
    },
  });
}

const RECURSION = { $ref: "<recursion>" };

/** Inlines internal refs; a ref already being inlined becomes a recursion marker. */
function inlineRefs(
  node: unknown,
  resolve: (ref: string) => unknown,
  active: ReadonlySet<string> = new Set(),
): unknown {
  if (Array.isArray(node)) return node.map((item) => inlineRefs(item, resolve, active));
  if (typeof node !== "object" || node === null) return node;

  const record = node as JsonSchema;

  if (typeof record.$ref === "string") {
    if (active.has(record.$ref) || record.$ref === "#") return RECURSION;
    const target = resolve(record.$ref);
    if (target === undefined) return { $ref: `<unresolved ${record.$ref}>` };
    return inlineRefs(target, resolve, new Set([...active, record.$ref]));
  }

  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => key !== "$defs" && key !== "$schema")
      .map(([key, value]) => [key, inlineRefs(value, resolve, active)]),
  );
}

// Formats with a standard JSON Schema / OpenAPI meaning; Zod adds its validation regex next to them.
const STANDARD_FORMATS = new Set([
  "date",
  "date-time",
  "duration",
  "email",
  "ipv4",
  "ipv6",
  "time",
  "uri",
  "uuid",
]);

// Pseudo formats Zod 4.5+ adds next to the `pattern` of `startsWith`, `endsWith` and `includes`.
const ZOD_PSEUDO_FORMATS = new Set(["starts_with", "ends_with", "includes"]);

// Keywords that annotate a schema without constraining a particular type.
const ANNOTATION_KEYWORDS = new Set([
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

/**
 * Intended differences, normalized on both sides:
 * - `const: x` and single-value `enum: [x]` are equivalent; literal numbers compare as `number`.
 * - `example: x` (Zod passes `.meta()` through) equals 3.1's `examples: [x]`.
 * - `anyOf: [X, {type: null}]` equals `type: [X.type, "null"]`.
 * - A bare multi-type `type: [a, b]` (Zod 4.5+) equals `anyOf: [{type: a}, {type: b}]`.
 * - An `allOf` of open object schemas equals one object with the merged properties (Zod 4.5+
 *   merges object intersections).
 * - OpenAPI-only `discriminator`, and `type: object` next to a union, are dropped.
 * - Zod's regex next to a standard `format` is dropped; `^ab.*` equals `^ab`.
 * - Zod 4.5+'s pseudo formats `starts_with`, `ends_with` and `includes` next to a `pattern` are
 *   dropped.
 * - `additionalProperties: {}` equals `true`.
 * - Zod's implied safe-integer bounds (±2^53-1) are dropped.
 * - A closed tuple (`items: false` + min/maxItems = prefixItems length) equals an open one.
 * - `required` is compared as a sorted set; an empty one equals none.
 */
function normalize(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalize);
  if (typeof node !== "object" || node === null) return node;

  const schema = Object.fromEntries(
    Object.entries(node as JsonSchema).map(([key, value]) => [
      key,
      key === "default" || key === "examples" || key === "example" ? value : normalize(value),
    ]),
  );

  if ("const" in schema) {
    schema.enum = [schema.const];
    delete schema.const;
  }
  if (schema.type === "integer" && Array.isArray(schema.enum)) {
    schema.type = "number";
  }
  if ("example" in schema) {
    schema.examples = [schema.example];
    delete schema.example;
  }
  delete schema.discriminator;
  if ((schema.anyOf || schema.oneOf) && schema.type === "object") {
    delete schema.type;
  }

  if (
    Array.isArray(schema.type) &&
    schema.type.length > 1 &&
    !("anyOf" in schema) &&
    Object.keys(schema).every((key) => ANNOTATION_KEYWORDS.has(key) || key === "type")
  ) {
    schema.anyOf = (schema.type as unknown[]).map((type) => ({ type }));
    delete schema.type;
  }

  const merged = mergeObjectAllOf(schema.allOf);
  if (merged) {
    delete schema.allOf;
    Object.assign(schema, merged);
  }

  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const branches = schema[unionKey];
    if (!Array.isArray(branches) || branches.length !== 2) continue;
    const nullIndex = branches.findIndex(
      (branch: JsonSchema) => branch.type === "null" && Object.keys(branch).length === 1,
    );
    const other = branches[1 - nullIndex] as JsonSchema | undefined;
    if (nullIndex !== -1 && other && typeof other.type === "string") {
      delete schema[unionKey];
      Object.assign(schema, other, { type: [other.type, "null"] });
    }
  }

  if (typeof schema.format === "string" && ZOD_PSEUDO_FORMATS.has(schema.format)) {
    delete schema.format;
  }
  if (typeof schema.format === "string" && STANDARD_FORMATS.has(schema.format)) {
    delete schema.pattern;
  }
  if (typeof schema.pattern === "string" && schema.pattern.endsWith(".*")) {
    schema.pattern = schema.pattern.slice(0, -2);
  }
  if (
    typeof schema.additionalProperties === "object" &&
    schema.additionalProperties !== null &&
    Object.keys(schema.additionalProperties).length === 0
  ) {
    schema.additionalProperties = true;
  }
  if (schema.maximum === Number.MAX_SAFE_INTEGER) delete schema.maximum;
  if (schema.minimum === Number.MIN_SAFE_INTEGER) delete schema.minimum;
  if (Array.isArray(schema.prefixItems) && schema.items === false) {
    const length = schema.prefixItems.length;
    if (schema.minItems === length && schema.maxItems === length) {
      delete schema.items;
      delete schema.minItems;
      delete schema.maxItems;
    }
  }
  if (Array.isArray(schema.required)) {
    if (schema.required.length === 0) delete schema.required;
    else schema.required = (schema.required as string[]).toSorted((a, b) => a.localeCompare(b));
  }

  return schema;
}

/**
 * Merges `allOf: [{type: object, properties, required}, ...]` into one object schema when every
 * branch is an open object with distinct properties. Returns undefined otherwise.
 */
function mergeObjectAllOf(branches: unknown): JsonSchema | undefined {
  if (!Array.isArray(branches) || branches.length < 2) return undefined;

  const properties: JsonSchema = {};
  const required: string[] = [];

  for (const branch of branches as unknown[]) {
    if (typeof branch !== "object" || branch === null) return undefined;
    const object = branch as JsonSchema;
    if (
      object.type !== "object" ||
      Object.keys(object).some((key) => !["type", "properties", "required"].includes(key))
    ) {
      return undefined;
    }
    for (const [name, value] of Object.entries((object.properties as JsonSchema) ?? {})) {
      if (name in properties) return undefined;
      properties[name] = value;
    }
    required.push(...((object.required as string[] | undefined) ?? []));
  }

  return normalize({ type: "object", properties, required }) as JsonSchema;
}

/** The schema without its per-property detail, so property mismatches are reported separately. */
function envelope(schema: unknown) {
  if (typeof schema !== "object" || schema === null || !("properties" in schema)) return schema;
  const { properties, ...rest } = schema as JsonSchema;
  return { ...rest, properties: Object.keys(properties as JsonSchema).toSorted() };
}

function getPath(node: unknown, keys: string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null ? (current as JsonSchema)[key] : undefined,
    node,
  );
}
