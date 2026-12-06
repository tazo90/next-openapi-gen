import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DiagnosticsCollector } from "@workspace/openapi-core/diagnostics/collector.js";
import { StandardSchemaProcessor } from "@workspace/openapi-core/schema/standard-schema/standard-schema-processor.js";

/**
 * These schemas implement Standard JSON Schema by hand, without any schema
 * library, so the backend is shown to depend on the interface alone.
 */
const STANDARD_HELPER = `
export function standard(input, output = input, extra = {}) {
  return {
    "~standard": {
      version: 1,
      vendor: "acme",
      validate: (value) => ({ value }),
      jsonSchema: {
        input: ({ target }) => (typeof input === "function" ? input(target) : input),
        output: ({ target }) => (typeof output === "function" ? output(target) : output),
      },
      ...extra,
    },
  };
}
`;

const tempDirs: string[] = [];

function setup(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-standard-schema-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "standard.mjs"), STANDARD_HELPER);
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), contents);
  }
  const diagnostics = new DiagnosticsCollector();
  return { dir, diagnostics, processor: new StandardSchemaProcessor([dir], diagnostics) };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("StandardSchemaProcessor", () => {
  it("uses the input for requests and one component when output matches", () => {
    const { processor, diagnostics } = setup({
      "user.mjs": `
        import { standard } from "./standard.mjs";
        export const User = standard({
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
        });
      `,
    });

    const expected = {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    };
    expect(processor.resolveSchema("User", "body")).toEqual(expected);
    expect(processor.resolveSchema("User", "response")).toEqual(expected);
    expect(processor.getReferenceName("User", "response")).toBe("User");
    expect(processor.getDefinedSchemas()).toEqual({ User: expected });
    expect(diagnostics.getAll()).toEqual([]);
  });

  it("emits <Name>Output for responses when the output differs", () => {
    const { processor } = setup({
      "product.mjs": `
        import { standard } from "./standard.mjs";
        export const Product = standard(
          { type: "object", properties: { tags: { type: "array", default: [] } } },
          { type: "object", properties: { tags: { type: "array", default: [] } }, required: ["tags"] },
        );
      `,
    });

    expect(processor.getReferenceName("Product", "body")).toBe("Product");
    expect(processor.getReferenceName("Product", "response")).toBe("ProductOutput");
    expect(processor.resolveSchema("Product", "params")).not.toHaveProperty("required");
    expect(processor.resolveSchema("Product", "response")).toMatchObject({ required: ["tags"] });
    expect(Object.keys(processor.getDefinedSchemas()).toSorted()).toEqual([
      "Product",
      "ProductOutput",
    ]);
  });

  it("hoists $defs and definitions into components and rewrites references", () => {
    const { processor } = setup({
      "order.mjs": `
        import { standard } from "./standard.mjs";
        export const Order = standard({
          type: "object",
          properties: {
            total: { $ref: "#/$defs/Money" },
            shipping: { $ref: "#/definitions/Address/properties/city" },
            parent: { $ref: "#" },
          },
          $defs: { Money: { type: "object", properties: { amount: { type: "number" } } } },
          definitions: { Address: { type: "object", properties: { city: { type: "string" } } } },
        });
      `,
    });

    expect(processor.resolveSchema("Order", "body")).toEqual({
      type: "object",
      properties: {
        total: { $ref: "#/components/schemas/Money" },
        shipping: { $ref: "#/components/schemas/Address/properties/city" },
        parent: { $ref: "#/components/schemas/Order" },
      },
    });
    expect(processor.getDefinedSchemas()).toMatchObject({
      Money: { type: "object", properties: { amount: { type: "number" } } },
      Address: { type: "object", properties: { city: { type: "string" } } },
    });
  });

  it("names a definition whose output differs <Name>Output and keeps self-references per direction", () => {
    const { processor } = setup({
      "invoice.mjs": `
        import { standard } from "./standard.mjs";
        const money = (strict) => ({
          type: "object",
          properties: { amount: { type: "number" } },
          ...(strict ? { additionalProperties: false } : {}),
        });
        export const Invoice = standard(
          { type: "object", properties: { total: { $ref: "#/$defs/Money" }, next: { $ref: "#" } }, $defs: { Money: money(false) } },
          { type: "object", properties: { total: { $ref: "#/$defs/Money" }, next: { $ref: "#" } }, $defs: { Money: money(true) } },
        );
      `,
    });

    expect(processor.resolveSchema("Invoice", "response")).toEqual({
      type: "object",
      properties: {
        total: { $ref: "#/components/schemas/MoneyOutput" },
        next: { $ref: "#/components/schemas/InvoiceOutput" },
      },
    });
    // Only the direction an operation used is a component so far.
    expect(Object.keys(processor.getDefinedSchemas()).toSorted()).toEqual([
      "InvoiceOutput",
      "MoneyOutput",
    ]);
    expect(processor.getDefinedSchemas()).toMatchObject({
      MoneyOutput: { additionalProperties: false },
    });

    processor.resolveSchema("Invoice", "body");
    expect(processor.getDefinedSchemas()).toMatchObject({
      Money: { properties: { amount: { type: "number" } } },
    });
    expect(processor.getDefinedSchemas()["Money"]).not.toHaveProperty("additionalProperties");
  });

  it("treats input and output that differ only by self-references as one component", () => {
    const { processor } = setup({
      "tree.mjs": `
        import { standard } from "./standard.mjs";
        export const Tree = standard({ type: "object", properties: { children: { type: "array", items: { $ref: "#" } } } });
      `,
    });

    expect(processor.getReferenceName("Tree", "response")).toBe("Tree");
    expect(Object.keys(processor.getDefinedSchemas())).toEqual(["Tree"]);
  });

  it("falls back to draft-07 when draft-2020-12 is not supported", () => {
    const { processor, diagnostics } = setup({
      "legacy-target.mjs": `
        import { standard } from "./standard.mjs";
        const byTarget = (target) => {
          if (target !== "draft-07") throw new Error("Unsupported target: " + target);
          return { $schema: "http://json-schema.org/draft-07/schema#", type: "string" };
        };
        export const Code = standard(byTarget);
      `,
    });

    expect(processor.resolveSchema("Code", "body")).toEqual({ type: "string" });
    expect(diagnostics.getAll()).toEqual([]);
  });

  it("uses the input when the output cannot be converted, and says so", () => {
    const { processor, diagnostics } = setup({
      "transform.mjs": `
        import { standard } from "./standard.mjs";
        export const Price = standard({ type: "string" }, () => {
          throw new Error("Transforms cannot be represented in JSON Schema");
        });
      `,
    });

    expect(processor.resolveSchema("Price", "response")).toEqual({ type: "string" });
    expect(processor.getReferenceName("Price", "response")).toBe("Price");
    expect(diagnostics.getAll()).toEqual([
      expect.objectContaining({
        code: "standard-schema-conversion-failed",
        message: expect.stringContaining("Its input schema is used instead."),
        metadata: { name: "Price", direction: "output" },
      }),
    ]);
  });

  it("reports a schema that only implements Standard Schema validation", () => {
    const { processor, diagnostics } = setup({
      "legacy.mjs": `
        export const Legacy = { "~standard": { version: 1, vendor: "zod", validate: (value) => ({ value }) } };
      `,
    });

    expect(processor.resolveSchema("Legacy", "body")).toBeNull();
    expect(diagnostics.getAll()).toEqual([
      expect.objectContaining({
        code: "standard-schema-without-json-schema",
        message: expect.stringContaining('(vendor "zod")'),
      }),
    ]);
  });

  it("leaves names it does not own to other backends without a diagnostic", () => {
    const { processor, diagnostics } = setup({
      "plain.mjs": `
        export const NotASchema = { type: "object" };
        export function helper() {}
      `,
    });

    expect(processor.resolveSchema("NotASchema", "body")).toBeNull();
    expect(processor.resolveSchema("Missing", "body")).toBeNull();
    expect(processor.resolveSchema("not-an-identifier", "body")).toBeNull();
    expect(processor.getReferenceName("NotASchema", "response")).toBeUndefined();
    expect(diagnostics.getAll()).toEqual([]);
  });

  it("loads TypeScript files with extensionless relative imports and callable schemas", () => {
    const { processor } = setup({
      "shapes.ts": `
        import { standard } from "./standard.mjs";
        import { idSchema } from "./id";
        type Json = Record<string, unknown>;
        // Callable, like an ArkType type.
        const callable = Object.assign((value: unknown) => value, idSchema);
        export const Id: typeof callable = callable;
        export { idSchema as IdAlias };
        export const Shape = standard({ type: "object" } satisfies Json);
      `,
      "id.ts": `
        import { standard } from "./standard.mjs";
        export const idSchema = standard({ type: "string", format: "uuid" });
      `,
    });

    expect(processor.resolveSchema("Id", "body")).toEqual({ type: "string", format: "uuid" });
    expect(processor.resolveSchema("IdAlias", "body")).toEqual({ type: "string", format: "uuid" });
    expect(processor.resolveSchema("Shape", "body")).toEqual({ type: "object" });
  });

  it("reports a module that throws while loading and keeps going", () => {
    const { processor, diagnostics } = setup({
      "broken.mjs": `
        export const Broken = 1;
        throw new Error("database not configured");
      `,
    });

    expect(processor.resolveSchema("Broken", "body")).toBeNull();
    expect(diagnostics.getAll()).toEqual([
      expect.objectContaining({
        code: "standard-schema-load-failed",
        message: expect.stringContaining("database not configured"),
      }),
    ]);
  });

  it("warns when two files export different schemas under one name and uses the first path", () => {
    const { processor, diagnostics, dir } = setup({
      "a/status.mjs": `
        import { standard } from "../standard.mjs";
        export const Status = standard({ type: "string", enum: ["open"] });
      `,
      "b/status.mjs": `
        import { standard } from "../standard.mjs";
        export const Status = standard({ type: "string", enum: ["paid"] });
      `,
    });

    expect(processor.resolveSchema("Status", "body")).toEqual({ type: "string", enum: ["open"] });
    expect(diagnostics.getAll()).toEqual([
      expect.objectContaining({
        code: "duplicate-schema-name",
        filePath: path.join(dir, "a", "status.mjs"),
      }),
    ]);
  });

  it("uses the output when the input cannot be converted, and reports a failure of both", () => {
    const { processor, diagnostics } = setup({
      "partial.mjs": `
        import { standard } from "./standard.mjs";
        export const OutputOnly = standard(() => {
          throw "no input";
        }, { type: "number" });
        export const Neither = standard(() => null, () => "nope");
      `,
    });

    expect(processor.resolveSchema("OutputOnly", "body")).toEqual({ type: "number" });
    expect(processor.getReferenceName("OutputOnly", "response")).toBe("OutputOnly");
    expect(processor.resolveSchema("Neither", "body")).toBeNull();
    expect(diagnostics.getAll().map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringMatching(
        /input of "OutputOnly".*draft-07: no input.*Its output schema is used instead\.$/,
      ),
      expect.stringMatching(/input of "Neither".*draft-2020-12: returned null.*\)\.$/),
      expect.stringMatching(/output of "Neither".*draft-07: returned string\)\.$/),
    ]);
  });

  it("prefixes a definition whose name another schema uses for a different definition", () => {
    const { processor } = setup({
      "defs.mjs": `
        import { standard } from "./standard.mjs";
        const withDef = (def) => ({ type: "object", properties: { a: { $ref: "#/$defs/Shared" } }, $defs: { Shared: def } });
        export const First = standard(withDef({ type: "string" }));
        export const Second = standard(withDef({ type: "number" }));
        export const Third = standard(withDef({ type: "string" }));
        export const Named = standard({ $ref: "#/$defs/First%20Name", $defs: { "First Name": { type: "boolean" } } });
      `,
    });

    expect(processor.resolveSchema("First", "body")).toMatchObject({
      properties: { a: { $ref: "#/components/schemas/Shared" } },
    });
    expect(processor.resolveSchema("Second", "body")).toMatchObject({
      properties: { a: { $ref: "#/components/schemas/Second_Shared" } },
    });
    // The same definition from another schema shares the component.
    expect(processor.resolveSchema("Third", "body")).toMatchObject({
      properties: { a: { $ref: "#/components/schemas/Shared" } },
    });
    expect(processor.resolveSchema("Named", "body")).toEqual({
      $ref: "#/components/schemas/Named_First_Name",
    });
    expect(processor.getDefinedSchemas()).toMatchObject({
      Shared: { type: "string" },
      Second_Shared: { type: "number" },
      Named_First_Name: { type: "boolean" },
    });
  });

  it("keeps other references relative to the component and leaves external ones alone", () => {
    const { processor } = setup({
      "refs.mjs": `
        import { standard } from "./standard.mjs";
        export const Refs = standard({
          type: "object",
          properties: {
            a: { type: "string" },
            b: { $ref: "#/properties/a" },
            c: { $ref: "#/$defs/Missing" },
            d: { $ref: "https://example.com/schema.json" },
            e: { allOf: [{ $ref: "#" }] },
          },
        });
      `,
    });

    expect(processor.resolveSchema("Refs", "body")).toMatchObject({
      properties: {
        b: { $ref: "#/components/schemas/Refs/properties/a" },
        c: { $ref: "#/components/schemas/Refs/$defs/Missing" },
        d: { $ref: "https://example.com/schema.json" },
        e: { allOf: [{ $ref: "#/components/schemas/Refs" }] },
      },
    });
  });

  it("ignores schemas without validation or conversion, and vendors that are not strings", () => {
    const { processor, diagnostics } = setup({
      "odd.mjs": `
        export const Empty = { "~standard": { version: 1, vendor: "acme" } };
        export const Unnamed = { "~standard": { version: 1, vendor: 42, validate: () => ({ value: 1 }) } };
      `,
    });

    expect(processor.resolveSchema("Empty", "body")).toBeNull();
    expect(processor.resolveSchema("Unnamed", "body")).toBeNull();
    expect(diagnostics.getAll()).toEqual([
      expect.objectContaining({
        message: expect.stringMatching(/^"Unnamed" implements Standard Schema but not/),
        metadata: { name: "Unnamed", vendor: "" },
      }),
    ]);
  });

  it("reports every schema source file as a dependency of a name it owns", () => {
    const { processor, dir } = setup({
      "user.mjs": `
        import { standard } from "./standard.mjs";
        export const User = standard({ type: "object" });
      `,
      "types.d.ts": "export declare const Typed: unknown;",
      "notes.md": "export const User = 1;",
      "node_modules/dep/index.mjs": "export const User = 1;",
      ".cache/user.mjs": "export const User = 1;",
    });

    expect(processor.getDependencyFiles(["User"])).toEqual([]);
    processor.getReferenceName("User", "body");
    expect(processor.getDependencyFiles(["Missing", "User"])).toEqual([
      path.join(dir, "standard.mjs"),
      path.join(dir, "user.mjs"),
    ]);
    expect(processor.getDependencyFiles(["Missing"])).toEqual([]);
    expect(
      new StandardSchemaProcessor([path.join(dir, "absent")]).resolveSchema("User"),
    ).toBeNull();
  });
});
