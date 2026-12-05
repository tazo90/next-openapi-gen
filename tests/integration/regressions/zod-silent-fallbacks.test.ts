import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DiagnosticsCollector } from "@workspace/openapi-core/diagnostics/collector.js";
import { ZodSchemaConverter } from "@workspace/openapi-core/schema/zod/zod-converter.js";

const roots: string[] = [];

function convert(source: string, schemaName: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-zod-fallbacks-"));
  roots.push(root);
  const filePath = path.join(root, "schemas.ts");
  fs.writeFileSync(filePath, source.trim());

  const diagnostics = new DiagnosticsCollector();
  const converter = new ZodSchemaConverter(root, undefined, undefined, diagnostics);
  const schema = converter.convertZodSchemaToOpenApi(schemaName);
  return { schema, diagnostics: diagnostics.getAll(), filePath };
}

describe("Zod silent fallbacks", () => {
  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("unwraps `as`, `satisfies`, non-null and parenthesized Zod expressions", () => {
    const { schema, diagnostics } = convert(
      `
      import { z } from "zod";

      export const CastSchema = z.object({
        p: (z.string() as unknown as z.ZodType<string>).nullable(),
        q: z.string() as unknown as z.ZodType<string>,
        r: z.number().int() satisfies z.ZodType<number>,
        s: z.boolean()!,
        t: (z.string()).optional(),
      });
      `,
      "CastSchema",
    );

    expect(schema?.properties).toEqual({
      p: { type: "string", nullable: true },
      q: { type: "string" },
      r: expect.objectContaining({ type: "integer" }),
      s: { type: "boolean" },
      t: { type: "string" },
    });
    expect(schema?.required).toEqual(["p", "q", "r", "s"]);
    expect(diagnostics).toEqual([]);
  });

  it("warns instead of emitting an object for non-Zod values such as Valibot schemas", () => {
    const { schema, diagnostics, filePath } = convert(
      `
      import * as v from "valibot";

      export const ValiBody = v.object({ name: v.string() });
      `,
      "ValiBody",
    );

    expect(schema).toEqual({});
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "unsupported-zod-expression",
        severity: "warning",
        filePath,
        message: expect.stringContaining("v.object(...)"),
      }),
    ]);
  });

  it("reports `z.custom<T>()` it cannot map instead of guessing a type", () => {
    const { schema, diagnostics } = convert(
      `
      import { z } from "zod";

      const isInstant = (value: unknown): value is Temporal.Instant => true;

      export const CustomSchema = z.object({
        instant: z.custom<Temporal.Instant>(isInstant),
        predicate: z.custom((value) => typeof value === "object"),
        text: z.custom<string>(),
        bytes: z.custom<Uint8Array>(),
      });
      `,
      "CustomSchema",
    );

    expect(schema?.properties).toEqual({
      instant: {},
      predicate: {},
      text: { type: "string" },
      bytes: { type: "string", contentMediaType: "application/octet-stream" },
    });
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "unresolved-zod-custom",
        message: expect.stringContaining("Temporal.Instant"),
      }),
      expect.objectContaining({ code: "unresolved-zod-custom" }),
    ]);
  });

  it("maps `z.instanceof` binary classes like `z.custom<T>()` does", () => {
    const { schema } = convert(
      `
      import { z } from "zod";

      export const UploadSchema = z.object({
        bytes: z.instanceof(Uint8Array),
        buffer: z.instanceof(ArrayBuffer),
      });
      `,
      "UploadSchema",
    );

    expect(schema?.properties).toEqual({
      bytes: { type: "string", contentMediaType: "application/octet-stream" },
      buffer: { type: "string", contentMediaType: "application/octet-stream" },
    });
  });

  it("does not wrap an unconstrained schema in a redundant nullable", () => {
    const { schema } = convert(
      `
      import { z } from "zod";

      export const JsonSchema = z.object({
        payload: z.json().nullable(),
        anything: z.unknown().nullable().describe("Free-form"),
        functional: z.nullable(z.any()),
      });
      `,
      "JsonSchema",
    );

    expect(schema?.properties).toEqual({
      payload: {},
      anything: { description: "Free-form" },
      functional: {},
    });
  });

  it("recognizes every Zod binding when a file imports Zod twice", () => {
    const { schema, diagnostics } = convert(
      `
      import { z } from "zod";
      import * as zm from "zod/mini";

      export const MixedSchema = z.object({
        plain: z.number(),
        int: z.int().min(0),
        mini: zm.optional(zm.boolean()),
        nested: zm.object({ id: z.string() }),
      });
      `,
      "MixedSchema",
    );

    expect(schema?.properties).toEqual({
      plain: { type: "number" },
      int: expect.objectContaining({ type: "integer", minimum: 0 }),
      mini: { type: "boolean" },
      nested: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    });
    expect(schema?.required).toEqual(["plain", "int", "nested"]);
    expect(diagnostics).toEqual([]);
  });

  it("reports a Zod helper call on an unknown binding instead of returning a string", () => {
    const { schema, diagnostics } = convert(
      `
      import { z } from "zod";
      import { helpers } from "./helpers";

      export const HelperSchema = z.object({ value: helpers.thing() });
      `,
      "HelperSchema",
    );

    expect(schema?.properties?.value).toEqual({});
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "unsupported-zod-expression",
        message: expect.stringContaining("helpers.thing(...)"),
      }),
    ]);
  });
});
