import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DiagnosticsCollector } from "@workspace/openapi-core/diagnostics/collector.js";
import { getOpenApiVersionProcessor } from "@workspace/openapi-core/openapi/version-processor.js";
import { ZodSchemaConverter } from "@workspace/openapi-core/schema/zod/zod-converter.js";
import type { OpenApiSchema } from "@workspace/openapi-core/shared/types.js";

// Zod constraints and idioms seen in real codebases (CentraKit, PermDock) that used to
// convert to a looser or wrong schema.
describe("Zod constraint and idiom regressions", () => {
  const roots: string[] = [];
  afterEach(() =>
    roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })),
  );

  function convertFile(source: string, names: string[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-zod-idioms-"));
    roots.push(root);
    const schemaFile = path.join(root, "schemas.ts");
    fs.writeFileSync(schemaFile, source);
    const diagnostics = new DiagnosticsCollector();
    const converter = new ZodSchemaConverter(root, undefined, undefined, diagnostics);
    const schemas = Object.fromEntries(
      names.map((name) => [name, converter.convertZodSchemaToOpenApi(name) ?? undefined]),
    );
    return { schemas, diagnostics: diagnostics.getAll() };
  }

  function finalizeSchema(version: "3.0" | "3.1", schema: OpenApiSchema | undefined) {
    const finalized = getOpenApiVersionProcessor(version).finalize({
      openapi: version === "3.0" ? "3.0.0" : "3.1.0",
      info: { title: "Fixture", version: "1.0.0" },
      paths: {},
      components: { schemas: { Bounded: schema ?? {} } },
    });
    return finalized.components?.schemas?.Bounded;
  }

  it("emits exclusive bounds for .gt/.lt in both the 3.0 and 3.1 forms", () => {
    const { schemas, diagnostics } = convertFile(
      [
        "import { z } from 'zod';",
        "export const Bounded = z.number().gt(1).lt(5);",
        "export const Inclusive = z.number().gte(1).lte(5);",
        "",
      ].join("\n"),
      ["Bounded", "Inclusive"],
    );

    expect(schemas.Bounded).toEqual({ type: "number", exclusiveMinimum: 1, exclusiveMaximum: 5 });
    expect(schemas.Inclusive).toEqual({ type: "number", minimum: 1, maximum: 5 });
    expect(diagnostics).toEqual([]);

    expect(finalizeSchema("3.1", schemas.Bounded)).toEqual({
      type: "number",
      exclusiveMinimum: 1,
      exclusiveMaximum: 5,
    });
    expect(finalizeSchema("3.0", schemas.Bounded)).toEqual({
      type: "number",
      minimum: 1,
      exclusiveMinimum: true,
      maximum: 5,
      exclusiveMaximum: true,
    });
  });

  it("follows .shape.key, .options[n] and enum spreads of another schema's options", () => {
    const { schemas, diagnostics } = convertFile(
      [
        "import { z } from 'zod';",
        "const DRAFT = 'draft';",
        "const KINDS = ['k1', 'k2'] as const;",
        "const SUBJECTS = { invoice: 'Invoice', quote: 'Quote' } as const;",
        "export const Status = z.enum(['sent', 'paid']);",
        "export const Invoice = z.object({ kind: z.enum(['credit', 'debit']), total: z.number() });",
        "export const Event = z.discriminatedUnion('type', [",
        "  z.object({ type: z.literal('a'), a: z.string() }),",
        "  z.object({ type: z.literal('b'), b: z.number() }),",
        "]);",
        "export const Target = z.object({",
        "  status: z.enum([DRAFT, ...Status.options]),",
        "  kinds: z.array(z.string()).max(KINDS.length),",
        "  kind: Invoice.shape.kind,",
        "  firstEvent: Event.options[0].partial(),",
        "  subject: z.enum(Object.keys(SUBJECTS) as [keyof typeof SUBJECTS]),",
        "});",
        "",
      ].join("\n"),
      ["Target"],
    );

    expect(schemas.Target?.properties).toEqual({
      status: { type: "string", enum: ["draft", "sent", "paid"] },
      kinds: { type: "array", items: { type: "string" }, maxItems: 2 },
      kind: { type: "string", enum: ["credit", "debit"] },
      firstEvent: {
        type: "object",
        properties: { type: { type: "string", enum: ["a"] }, a: { type: "string" } },
      },
      subject: { type: "string", enum: ["invoice", "quote"] },
    });
    expect(diagnostics).toEqual([]);
  });

  it("covers the other member and expression forms, and reports what stays unresolved", () => {
    const { schemas, diagnostics } = convertFile(
      [
        "import { z } from 'zod';",
        "const PREFIX = 'ab';",
        "const LEVELS = { low: 1, high: 2 } as const;",
        "const BASE = ['x'] as const;",
        "const ALL = [...BASE, 'y'] as const;",
        "export const Tags = z.array(z.string().min(2));",
        "export const Color = z.enum(['red', 'green']);",
        "export const Target = z.object({",
        "  tag: Tags.element,",
        "  firstColor: Color.options[0],",
        "  level: z.enum(Object.values(LEVELS) as [1, 2]),",
        "  code: z.string().max(PREFIX.length).default(PREFIX),",
        "  all: z.array(z.string()).length(ALL['length']),",
        "  dynamic: z.enum(Object.entries(LEVELS) as never),",
        "  spread: z.enum([...compute().options]),",
        "  missing: z.enum([UNKNOWN]),",
        "  unknownMember: Color.shape.red,",
        "});",
        "",
      ].join("\n"),
      ["Target"],
    );

    expect(schemas.Target?.properties).toEqual({
      tag: { type: "string", minLength: 2 },
      firstColor: { type: "string", enum: ["red"] },
      level: { type: "number", enum: [1, 2] },
      code: { type: "string", maxLength: 2, default: "ab" },
      all: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 },
      dynamic: { type: "string" },
      spread: { type: "string" },
      missing: { type: "string" },
      unknownMember: {},
    });
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "unresolved-zod-enum",
      "unsupported-zod-expression",
      "unresolved-zod-enum",
      "unresolved-zod-enum",
      "unsupported-zod-expression",
    ]);
  });
});
