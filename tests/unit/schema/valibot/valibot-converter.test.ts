import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DiagnosticsCollector } from "@workspace/openapi-core/diagnostics/collector.js";
import { ValibotSchemaConverter } from "@workspace/openapi-core/schema/valibot/valibot-converter.js";

const roots: string[] = [];

function createProject(files: Record<string, string>, apiFiles: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "valibot-converter-"));
  roots.push(root);
  const write = (base: string, entries: Record<string, string>) => {
    for (const [relativePath, contents] of Object.entries(entries)) {
      const filePath = path.join(root, base, relativePath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, contents);
    }
  };
  write("schemas", files);
  write("api", apiFiles);
  const diagnostics = new DiagnosticsCollector();
  const converter = new ValibotSchemaConverter(path.join(root, "schemas"), {
    apiDir: path.join(root, "api"),
    diagnostics,
  });
  return { root, converter, diagnostics };
}

function codes(diagnostics: DiagnosticsCollector): string[] {
  return diagnostics.getAll().map((diagnostic) => diagnostic.code);
}

afterEach(() => {
  roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
});

describe("ValibotSchemaConverter", () => {
  it("references exported schemas as components and inlines private helpers", () => {
    const { converter } = createProject({
      "user.ts": `
        import * as v from "valibot";
        const Email = v.pipe(v.string(), v.email());
        export const AddressSchema = v.object({ city: v.string() });
        export const UserSchema = v.object({
          email: Email,
          address: AddressSchema,
          previous: v.nullable(AddressSchema),
          described: v.pipe(AddressSchema, v.description("Billing address")),
        });
      `,
    });

    expect(converter.resolveSchema("UserSchema")).toEqual({
      type: "object",
      properties: {
        email: { type: "string", format: "email" },
        address: { $ref: "#/components/schemas/AddressSchema" },
        previous: { anyOf: [{ $ref: "#/components/schemas/AddressSchema" }, { type: "null" }] },
        described: {
          allOf: [{ $ref: "#/components/schemas/AddressSchema" }],
          description: "Billing address",
        },
      },
      required: ["email", "address", "previous", "described"],
    });
    expect(Object.keys(converter.getDefinedSchemas()).toSorted()).toEqual([
      "AddressSchema",
      "UserSchema",
    ]);
    expect(converter.resolveSchema("Missing")).toBeNull();
    expect(converter.hasSchema("UserSchema")).toBe(true);
  });

  it("splits input and output components when a pipe transforms or a default fills a value", () => {
    const { converter } = createProject({
      "query.ts": `
        import * as v from "valibot";
        export const QuerySchema = v.object({
          page: v.optional(v.pipe(v.string(), v.transform(Number), v.integer(), v.minValue(1)), "1"),
          size: v.optional(v.number(), 20),
          flag: v.pipe(v.string(), v.toBoolean()),
          when: v.pipe(v.string(), v.toDate()),
          big: v.pipe(v.string(), v.toBigint()),
          json: v.pipe(v.string(), v.parseJson()),
          text: v.pipe(v.number(), v.toString()),
          upper: v.pipe(v.string(), v.transform((value) => value.toUpperCase())),
          items: v.pipe(v.array(v.string()), v.mapItems((value) => value.length)),
        });
        export const PlainSchema = v.object({ id: v.string() });
      `,
    });

    expect(converter.getSchemaReferenceName("QuerySchema", "body")).toBe("QuerySchema");
    expect(converter.getSchemaReferenceName("QuerySchema", "response")).toBe("QuerySchemaOutput");
    expect(converter.getSchemaReferenceName("PlainSchema", "response")).toBe("PlainSchema");

    expect(converter.resolveSchema("QuerySchema", "params")).toEqual({
      type: "object",
      properties: {
        page: { type: "string", default: "1" },
        size: { type: "number", default: 20 },
        flag: { type: "string" },
        when: { type: "string" },
        big: { type: "string" },
        json: { type: "string" },
        text: { type: "number" },
        upper: { type: "string" },
        items: { type: "array", items: { type: "string" } },
      },
      required: ["flag", "when", "big", "json", "text", "upper", "items"],
    });
    expect(converter.resolveSchema("QuerySchema", "response")).toEqual({
      type: "object",
      properties: {
        page: { type: "integer", minimum: 1 },
        size: { type: "number", default: 20 },
        flag: { type: "boolean" },
        when: { type: "string", format: "date-time" },
        big: { type: "integer", format: "int64" },
        json: {},
        text: { type: "string" },
        upper: {},
        items: { type: "array", items: {} },
      },
      required: ["page", "size", "flag", "when", "big", "json", "text", "upper", "items"],
    });
  });

  it("maps types inferred from schemas to the schema component", () => {
    const { converter } = createProject({
      "types.ts": `
        import type * as v from "valibot";
        import { type InferInput } from "valibot";
        import { ProductSchema } from "./product";
        export type Product = v.InferOutput<typeof ProductSchema>;
        export type ProductInput = InferInput<typeof ProductSchema>;
        export type NotInferred = v.GenericSchema<string>;
      `,
      "product.ts": `
        import * as v from "valibot";
        export const ProductSchema = v.object({ id: v.string() });
      `,
    });

    expect(converter.getSchemaReferenceName("Product", "response")).toBe("ProductSchema");
    expect(converter.getSchemaReferenceName("ProductInput", "body")).toBe("ProductSchema");
    expect(converter.hasSchema("NotInferred")).toBe(false);
  });

  it("supports named imports, async variants, and schemas re-exported through barrels", () => {
    const { converter } = createProject({
      "index.ts": `export * from "./parts"; export { Label as LabelSchema } from "./label";`,
      "parts.ts": `
        import { objectAsync, pipeAsync, string as str, minLength } from "valibot";
        import { LabelSchema } from "./index";
        export const PartSchema = objectAsync({ name: pipeAsync(str(), minLength(2)), label: LabelSchema });
      `,
      "label.ts": `
        import * as v from "valibot";
        const Label = v.picklist(["new", "used"]);
        export { Label };
      `,
      "order.ts": `
        import * as v from "valibot";
        import { PartSchema, LabelSchema } from "./index";
        export const OrderSchema = v.object({ parts: v.array(PartSchema), label: LabelSchema });
      `,
    });

    expect(converter.resolveSchema("OrderSchema")).toEqual({
      type: "object",
      properties: {
        parts: { type: "array", items: { $ref: "#/components/schemas/PartSchema" } },
        label: { $ref: "#/components/schemas/Label" },
      },
      required: ["parts", "label"],
    });
    expect(converter.resolveSchema("PartSchema")).toEqual({
      type: "object",
      properties: {
        name: { type: "string", minLength: 2 },
        label: { $ref: "#/components/schemas/Label" },
      },
      required: ["name", "label"],
    });
    expect(converter.resolveSchema("Label")).toEqual({ type: "string", enum: ["new", "used"] });
  });

  it("resolves enums, constants, spreads and object helpers statically", () => {
    const { converter } = createProject({
      "constants.ts": `
        export const ROLES = ["owner", "member"] as const;
        export const LIMITS = { name: 64 } as const;
        export enum Status { Open = "open", Closed = "closed" }
        export enum Priority { Low, High = 5, Urgent }
        export const Region = { Eu: "eu", Us: "us" } as const;
      `,
      "team.ts": `
        import * as v from "valibot";
        import { LIMITS, Priority, Region, ROLES, Status } from "./constants";
        const timestamps = { createdAt: v.string(), updatedAt: v.optional(v.string()) };
        const BaseSchema = v.object({ id: v.string() });
        export const MemberSchema = v.object({
          ...BaseSchema.entries,
          ...timestamps,
          role: v.picklist(ROLES),
          name: v.pipe(v.string(), v.maxLength(LIMITS.name)),
          status: v.enum(Status),
          priority: v.enum(Priority),
          region: v.picklist(Object.values(Region)),
          statusKeys: v.picklist(Object.keys(Status)),
          openLiteral: v.literal(Status.Open),
          negative: v.literal(-1),
          template: v.literal(\`fixed\`),
          bigLiteral: v.literal(10n),
          "quoted-key": v.boolean(),
          7: v.number(),
        });
        export const MemberKeysSchema = v.keyof(BaseSchema);
        export const MergedSchema = v.object(v.entriesFromObjects([BaseSchema, v.object({ extra: v.number() })]));
        export const ListedSchema = v.object(v.entriesFromList(["a", "b"], v.optional(v.string())));
        export const RequiredSchema = v.required(v.object({ a: v.optional(v.string()), b: v.optional(v.number()) }), ["a"]);
      `,
    });

    expect(converter.resolveSchema("MemberSchema")).toEqual({
      type: "object",
      properties: {
        id: { type: "string" },
        createdAt: { type: "string" },
        updatedAt: { type: "string" },
        role: { type: "string", enum: ["owner", "member"] },
        name: { type: "string", maxLength: 64 },
        status: { type: "string", enum: ["open", "closed"] },
        priority: { type: "integer", enum: [0, 5, 6] },
        region: { type: "string", enum: ["eu", "us"] },
        statusKeys: { type: "string", enum: ["Open", "Closed"] },
        openLiteral: { type: "string", enum: ["open"] },
        negative: { type: "integer", enum: [-1] },
        template: { type: "string", enum: ["fixed"] },
        bigLiteral: { type: "integer", format: "int64", enum: [10] },
        "quoted-key": { type: "boolean" },
        "7": { type: "number" },
      },
      required: [
        "id",
        "createdAt",
        "role",
        "name",
        "status",
        "priority",
        "region",
        "statusKeys",
        "openLiteral",
        "negative",
        "template",
        "bigLiteral",
        "quoted-key",
        "7",
      ],
    });
    expect(converter.resolveSchema("MemberKeysSchema")).toEqual({ type: "string", enum: ["id"] });
    expect(converter.resolveSchema("MergedSchema")).toEqual({
      type: "object",
      properties: { id: { type: "string" }, extra: { type: "number" } },
      required: ["id", "extra"],
    });
    expect(converter.resolveSchema("ListedSchema")).toEqual({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
    });
    expect(converter.resolveSchema("RequiredSchema")).toEqual({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "number" } },
      required: ["a"],
    });
  });

  it("converts primitives, wrappers, unions, and recursive schemas", () => {
    const { converter } = createProject({
      "misc.ts": `
        import * as v from "valibot";
        export const TreeSchema = v.object({
          children: v.array(v.lazy(() => TreeSchema)),
          parent: v.optional(v.lazy(function () { return TreeSchema; })),
        });
        export const MiscSchema = v.object({
          bigint: v.bigint(),
          date: v.date(),
          file: v.file(),
          blob: v.blob(),
          nan: v.nan(),
          any: v.any(),
          set: v.set(v.string()),
          map: v.map(v.string(), v.number()),
          instanceDate: v.instance(Date),
          instanceFile: v.instance(File),
          maybe: v.union([v.string(), v.undefined()]),
          nullableUnion: v.union([v.string(), v.number(), v.null()]),
          literalUnion: v.union([v.literal("a"), v.literal("b")]),
          strict: v.nonNullable(v.nullable(v.string())),
          strictRef: v.nonNullish(v.nullish(TreeSchema)),
          unwrapped: v.unwrap(v.optional(v.number())),
          nonOptional: v.nonOptional(v.optional(v.number())),
          fallback: v.fallback(v.string(), "x"),
          refDefault: v.optional(TreeSchema, {}),
          functionDefault: v.optional(v.string(), () => "now"),
          sized: v.pipe(v.string(), v.empty()),
          sizedArray: v.pipe(v.array(v.string()), v.length(2), v.empty()),
          exactEntries: v.pipe(v.record(v.string(), v.string()), v.entries(2)),
          ip: v.pipe(v.string(), v.ip()),
          values: v.pipe(v.string(), v.values(["a", "b"])),
          patterns: v.pipe(v.string(), v.mac48(), v.mac()),
          mac: v.pipe(v.string(), v.mac()),
          mac64: v.pipe(v.string(), v.mac64()),
          jws: v.pipe(v.string(), v.jwsCompact()),
          arrayIncludes: v.pipe(v.array(v.string()), v.includes("x")),
          dateBound: v.pipe(v.date(), v.minValue(new Date(0))),
          casted: (v.string() as unknown as v.GenericSchema<string>),
        });
      `,
    });

    expect(converter.resolveSchema("TreeSchema")).toEqual({
      type: "object",
      properties: {
        children: { type: "array", items: { $ref: "#/components/schemas/TreeSchema" } },
        parent: { $ref: "#/components/schemas/TreeSchema" },
      },
      required: ["children"],
    });

    const misc = converter.resolveSchema("MiscSchema", "body");
    expect(misc?.properties).toMatchObject({
      bigint: { type: "integer", format: "int64" },
      date: { type: "string", format: "date-time" },
      file: { type: "string", contentMediaType: "application/octet-stream" },
      blob: { type: "string", contentMediaType: "application/octet-stream" },
      nan: { type: "number" },
      any: {},
      set: { type: "array", uniqueItems: true, items: { type: "string" } },
      map: { type: "object", additionalProperties: { type: "number" } },
      instanceDate: { type: "string", format: "date-time" },
      instanceFile: { type: "string", contentMediaType: "application/octet-stream" },
      maybe: { type: "string" },
      nullableUnion: { anyOf: [{ type: "string" }, { type: "number" }], nullable: true },
      literalUnion: { type: "string", enum: ["a", "b"] },
      strict: { type: "string" },
      strictRef: { $ref: "#/components/schemas/TreeSchema" },
      unwrapped: { type: "number" },
      nonOptional: { type: "number" },
      fallback: { type: "string" },
      refDefault: { allOf: [{ $ref: "#/components/schemas/TreeSchema" }], default: {} },
      functionDefault: { type: "string" },
      sized: { type: "string", maxLength: 0 },
      sizedArray: { type: "array", minItems: 2, maxItems: 0 },
      exactEntries: { minProperties: 2, maxProperties: 2 },
      ip: {
        anyOf: [
          { type: "string", format: "ipv4" },
          { type: "string", format: "ipv6" },
        ],
      },
      values: { type: "string", enum: ["a", "b"] },
      jws: { type: "string" },
      arrayIncludes: { type: "array", items: { type: "string" } },
      dateBound: { type: "string", format: "date-time" },
      casted: { type: "string" },
    });
    expect(misc?.properties?.patterns?.pattern).toContain("){5}");
    expect(misc?.properties?.mac?.pattern).toContain("|^(?:[\\da-fA-F]{2}:){7}");
    expect(misc?.properties?.mac64?.pattern).toContain("){7}");
    expect(misc?.properties?.jws?.pattern).toMatch(/^\^/);
  });

  it("emits diagnostics instead of silently guessing a shape", () => {
    const { converter, diagnostics } = createProject({
      "bad.ts": `
        import * as v from "valibot";
        import { externalSchema } from "some-package";
        const helper = (value: string) => value;
        const NotASchema = 42;
        const options = [v.string()];
        export const BadSchema = v.object({
          custom: v.custom<string>((value) => typeof value === "string"),
          promise: v.promise(),
          fn: v.function(),
          symbol: v.symbol(),
          instance: v.instance(Map),
          action: v.email(),
          unknown: v.someFutureSchema(),
          external: externalSchema,
          notSchema: NotASchema,
          call: helper("x"),
          unknownAction: v.pipe(v.string(), v.someFutureAction(), helper),
          dynamicLength: v.pipe(v.string(), v.minLength(Number(process.env.MIN))),
          dynamicRegex: v.pipe(v.string(), v.regex(new RegExp("x"))),
          dynamicLiteral: v.literal(Symbol.iterator),
          dynamicPicklist: v.picklist(getOptions()),
          dynamicEnum: v.enum(getEnum()),
          dynamicValue: v.pipe(v.string(), v.value(getValue())),
          dynamicValues: v.pipe(v.string(), v.values(getValue())),
          dynamicExamples: v.pipe(v.string(), v.examples(getValue())),
          dynamicMetadata: v.pipe(v.string(), v.metadata(getValue())),
          dynamicTitle: v.pipe(v.string(), v.title(getValue())),
          dynamicVariant: v.variant(getValue(), [v.object({})]),
          dynamicLazy: v.lazy(getValue),
          dynamicOptions: v.union(getOptions()),
          spreadOptions: v.union(options),
          dynamicEntries: v.object(getEntries()),
          computedKey: v.object({ [getKey()]: v.string() }),
          pickDynamic: v.pick(v.object({ a: v.string() }), getKeys()),
          omitNonObject: v.omit(v.string(), ["a"]),
          numberAsMinValue: v.pipe(v.number(), v.minValue(getValue())),
        });
      `,
    });

    const schema = converter.resolveSchema("BadSchema");
    expect(schema?.properties).toMatchObject({
      custom: {},
      promise: {},
      action: {},
      unknown: {},
      external: {},
      notSchema: {},
      call: {},
      unknownAction: { type: "string" },
      dynamicLength: { type: "string" },
      dynamicVariant: { oneOf: [{ type: "object", properties: {} }] },
      spreadOptions: { type: "string" },
      omitNonObject: { type: "string" },
    });
    expect(new Set(codes(diagnostics))).toEqual(
      new Set([
        "unsupported-valibot-schema",
        "valibot-action-outside-pipe",
        "unknown-valibot-function",
        "unresolved-valibot-reference",
        "unsupported-valibot-expression",
        "unknown-valibot-action",
        "unresolved-valibot-argument",
        "unresolved-valibot-entries",
      ]),
    );
    expect(diagnostics.getAll()).toContainEqual(
      expect.objectContaining({
        code: "unknown-valibot-action",
        severity: "warning",
        metadata: { name: "someFutureAction" },
      }),
    );
  });

  it("indexes route-file schemas lazily and warns about duplicate schema names", () => {
    const { converter, diagnostics, root } = createProject(
      {
        "a.ts": `import * as v from "valibot"; export const Shared = v.object({ fromA: v.string() });`,
        "b.ts": `import * as v from "valibot"; export const Shared = v.object({ fromB: v.string() });`,
        "plain.ts": `export const notValibot = 1;`,
        "broken.ts": `import * as v from "valibot"; export const = ;`,
      },
      {
        "orders/route.ts": `
          import * as v from "valibot";
          const CreateOrderBody = v.object({ sku: v.string() });
          export async function POST(request: Request) {
            return Response.json(v.parse(CreateOrderBody, await request.json()));
          }
        `,
      },
    );

    expect(converter.resolveSchema("Shared")?.properties).toHaveProperty("fromA");
    expect(codes(diagnostics)).toContain("duplicate-valibot-schema-name");
    expect(converter.resolveSchema("CreateOrderBody")).toEqual({
      type: "object",
      properties: { sku: { type: "string" } },
      required: ["sku"],
    });
    expect(converter.getSchemaFiles("CreateOrderBody")).toEqual([
      path.join(root, "api", "orders", "route.ts"),
    ]);
    expect(converter.getSchemaFiles("Unknown")).toEqual([]);
  });

  it("converts every exported schema when preprocessing schema directories", () => {
    const { converter } = createProject({
      "nested/one.ts": `import * as v from "valibot"; export const OneSchema = v.string();`,
      "two.tsx": `import * as v from "valibot"; export const TwoSchema = v.number(); export const parsed = v.parse(TwoSchema, 1);`,
      "types.d.ts": `export declare const Declared: unknown;`,
      "node_modules/pkg/index.ts": `import * as v from "valibot"; export const Ignored = v.string();`,
    });

    converter.preprocessSchemaDirectories();

    expect(converter.getDefinedSchemas()).toEqual({
      OneSchema: { type: "string" },
      TwoSchema: { type: "number" },
    });
  });

  it("tolerates a missing schema directory and a converter without options", () => {
    const converter = new ValibotSchemaConverter(path.join(os.tmpdir(), "missing-valibot-dir"));
    expect(converter.resolveSchema("Anything")).toBeNull();
    converter.preprocessSchemaDirectories();
    expect(converter.getDefinedSchemas()).toEqual({});
  });
});

describe("ValibotSchemaConverter edge cases", () => {
  it("covers less common syntax without losing information", () => {
    const { converter, diagnostics, root } = createProject({
      "barrel.ts": `
        export { Named as NamedSchema } from "./named";
        export * from "some-package";
        export * from "./cycle-a";
      `,
      "cycle-a.ts": `export * from "./cycle-b";`,
      "cycle-b.ts": `export * from "./cycle-a";`,
      "named.ts": `
        import { object as obj, "string" as str, enum_, InferOutput } from "valibot";
        import other from "./default-export";
        export const Named = obj({ id: str(), mode: enum_({ A: "a" }) });
        export type NamedType = InferOutput<typeof Named>;
        export type NotSchema = InferOutput<Named>;
        export type Qualified = Other.InferOutput<typeof Named>;
        export const usesDefault = other;
      `,
      "default-export.ts": `export default 1;`,
      "edge.ts": `
        import * as v from "valibot";
        import { NamedSchema, Missing } from "./barrel";
        import { Shared } from "../outside/shared";
        enum Signed { Below = -2, Next }
        let uninitialized;
        export { Signed };
        export * as everything from "./named";
        const trimmed = v.trim();
        const Region = { Eu: "eu" } as const;
        const Base = v.object({ id: v.string(), note: v.optional(v.string()) });
        export const EdgeSchema = v.object({
          ["computed-key"]: v.string(),
          [1]: v.string(),
          floats: v.picklist([1.5, 2]),
          mixed: v.picklist(["a", 1]),
          float: v.literal(1.5),
          signed: v.enum(Signed),
          region: v.enum(Region),
          noArgs: v.array(),
          emptyPipe: v.pipe(),
          helperPipe: v.pipe(trimmed),
          refPipe: v.pipe(NamedSchema, v.trim(), trimmed),
          memberCall: v.pipe(v.string(), helpers.check()),
          keyofString: v.keyof(v.string()),
          missing: Missing,
          outside: Shared,
          blockLazy: v.lazy(() => { const value = 1; }),
          inlineVariant: v.variant("kind", [v.object({ kind: v.literal("a") }), NamedSchema]),
          defaults: v.object({
            nullDefault: v.nullable(v.string(), null),
            intDefault: v.optional(v.pipe(v.number(), v.integer()), 2),
            boolDefault: v.optional(v.boolean(), true),
            arrayDefault: v.optional(v.array(v.string()), ["a"]),
            objectDefault: v.optional(v.object({}), {}),
            wrongDefault: v.optional(v.number(), "x"),
            spreadDefault: v.optional(v.array(v.string()), [...["a"], "b"]),
            spreadObject: v.optional(v.object({}), { ...{ a: 1 } }),
            holeDefault: v.optional(v.array(v.string()), [, "a"]),
            badSpread: v.optional(v.array(v.string()), [...notStatic]),
            badObjectSpread: v.optional(v.object({}), { ...notStatic }),
            methodDefault: v.optional(v.object({}), { method() {} }),
            nestedBad: v.optional(v.array(v.string()), [notStatic]),
            templateDefault: v.optional(v.string(), \`t\`),
            undefinedDefault: v.optional(v.string(), undefined),
            computedMember: v.optional(v.string(), Region["Eu"]),
            missingEnumMember: v.optional(v.string(), Signed.Missing),
            enumMember: v.optional(v.number(), Signed.Next),
            enumKeys: v.optional(v.array(v.string()), Object.keys(Region)),
            enumValues: v.optional(v.array(v.number()), Object.values(Signed)),
            unknownObject: v.optional(v.array(v.string()), Object.values(notStatic)),
          }),
          overridden: v.object({ ...Base.entries, id: v.optional(v.string()) }),
          entriesSpread: v.object({ ...v.object({ inline: v.number() }).entries, ...v.partial(Base).entries, ...Unknown.entries }),
          listed: v.object(v.entriesFromList(getKeys(), v.string())),
          requiredList: v.object(v.entriesFromList(["x"], v.string())),
          methodEntry: v.object({ method() {} }),
          unknownEntries: v.object(unknownEntries),
          omitDynamic: v.omit(Base, getKeys()),
          requiredAll: v.required(Base),
          multiNull: v.nonNullable(v.union([v.string(), v.number(), v.null()])),
          plainNonNullable: v.nonNullable(v.string()),
          noOptions: v.union(),
        });
      `,
      "dangling.ts": "",
    });
    fs.mkdirSync(path.join(root, "outside"));
    fs.writeFileSync(
      path.join(root, "outside", "shared.ts"),
      `import * as v from "valibot"; export const Shared = v.number(); export const NamedSchema = v.boolean();`,
    );
    fs.symlinkSync(path.join(root, "nowhere.ts"), path.join(root, "schemas", "broken-link.ts"));
    fs.writeFileSync(
      path.join(root, "schemas", "dup.ts"),
      `import * as v from "valibot"; import { Named } from "./named"; export type NamedType = v.InferOutput<typeof Named>; export const Shared = v.string();`,
    );

    const edge = converter.resolveSchema("EdgeSchema", "body");
    expect(edge?.properties).toMatchObject({
      "computed-key": { type: "string" },
      floats: { type: "number", enum: [1.5, 2] },
      mixed: { enum: ["a", 1] },
      float: { type: "number", enum: [1.5] },
      signed: { type: "integer", enum: [-2, -1] },
      region: { type: "string", enum: ["eu"] },
      noArgs: { type: "array", items: {} },
      emptyPipe: {},
      helperPipe: {},
      refPipe: { $ref: "#/components/schemas/Named" },
      memberCall: { type: "string" },
      keyofString: { type: "string", enum: [] },
      missing: {},
      outside: { type: "number" },
      blockLazy: {},
      inlineVariant: {
        discriminator: { propertyName: "kind" },
        oneOf: [
          { type: "object", properties: { kind: { type: "string", enum: ["a"] } } },
          { $ref: "#/components/schemas/Named" },
        ],
      },
      overridden: { properties: { id: { type: "string" } } },
      entriesSpread: {
        properties: { inline: { type: "number" }, id: { type: "string" } },
        required: ["inline"],
      },
      requiredList: { required: ["x"] },
      omitDynamic: { required: ["id"] },
      requiredAll: { required: ["id", "note"] },
      multiNull: { anyOf: [{ type: "string" }, { type: "number" }] },
      plainNonNullable: { type: "string" },
      noOptions: { anyOf: [] },
    });
    expect(edge?.properties?.defaults?.properties).toMatchObject({
      nullDefault: { default: null },
      intDefault: { type: "integer", default: 2 },
      boolDefault: { default: true },
      arrayDefault: { default: ["a"] },
      objectDefault: { default: {} },
      wrongDefault: { type: "number" },
      spreadDefault: { default: ["a", "b"] },
      spreadObject: { default: { a: 1 } },
      templateDefault: { default: "t" },
      computedMember: { default: "eu" },
      enumMember: { default: -1 },
      enumKeys: { default: ["Eu"] },
      enumValues: { default: [-2, -1] },
    });
    for (const key of [
      "wrongDefault",
      "holeDefault",
      "badSpread",
      "badObjectSpread",
      "methodDefault",
      "nestedBad",
      "undefinedDefault",
      "missingEnumMember",
      "unknownObject",
    ]) {
      expect(edge?.properties?.defaults?.properties?.[key]).not.toHaveProperty("default");
    }

    expect(edge?.properties?.overridden).not.toHaveProperty("required");

    // The schemaDir declaration owns the name; the same-named import from outside is inlined.
    expect(converter.resolveSchema("Shared")).toEqual({ type: "string" });
    expect(converter.getSchemaReferenceName("NamedType")).toBe("Named");
    expect(converter.hasSchema("NotSchema")).toBe(false);
    expect(converter.hasSchema("Qualified")).toBe(false);
    expect(codes(diagnostics)).toContain("unresolved-valibot-reference");
  });

  it("reuses the route index and skips schema files under apiDir", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "valibot-converter-"));
    roots.push(root);
    fs.mkdirSync(path.join(root, "schemas"));
    fs.writeFileSync(
      path.join(root, "schemas", "a.ts"),
      `import * as v from "valibot"; export const A = v.string(); const Hidden = v.number();`,
    );
    const converter = new ValibotSchemaConverter([path.join(root, "schemas")], { apiDir: root });

    expect(converter.resolveSchema("Hidden")).toBeNull();
    expect(converter.resolveSchema("Hidden")).toBeNull();
    expect(converter.resolveSchema("A")).toEqual({ type: "string" });
  });
});
