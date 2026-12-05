import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, describe, expect, it } from "vitest";

import { ZodSchemaConverter } from "@workspace/openapi-core/schema/zod/zod-converter.js";

const roots: string[] = [];

function setup(source: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-zod-io-"));
  roots.push(root);
  fs.writeFileSync(path.join(root, "schemas.ts"), source.trim());
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Zod input/output component variants", () => {
  it("gives a reference the final name whichever direction is converted first", () => {
    const root = setup(`
      import { z } from "zod";
      export const Settings = z.object({ theme: z.string().default("light") });
    `);

    const converter = new ZodSchemaConverter(root);
    converter.convertZodSchemaToOpenApi("Settings", "response");
    expect(converter.getSchemaReferenceName("Settings", "response")).toBe("SettingsOutput");
    expect(converter.getSchemaReferenceName("Settings", "body")).toBe("Settings");
    expect(converter.getSchemaReferenceName("Settings", "params")).toBe("Settings");

    const schemas = converter.getProcessedSchemas();
    expect(schemas.Settings?.required).toBeUndefined();
    expect(schemas.SettingsOutput?.required).toEqual(["theme"]);
  });

  it("does not split a schema whose input and output are the same", () => {
    const root = setup(`
      import { z } from "zod";
      export const Plain = z.object({ name: z.string(), nickname: z.string().optional() });
    `);

    const converter = new ZodSchemaConverter(root);
    converter.convertZodSchemaToOpenApi("Plain", "body");
    expect(converter.getSchemaReferenceName("Plain", "body")).toBe("Plain");
    expect(converter.getSchemaReferenceName("Plain", "response")).toBe("Plain");
    expect(converter.getProcessedSchemas().PlainOutput).toBeUndefined();
  });

  it("splits a schema that extends one with defaults, and its parents", () => {
    const root = setup(`
      import { z } from "zod";
      const Base = z.object({ page: z.number().default(1) });
      export const Extended = Base.extend({ q: z.string() });
      export const Envelope = z.object({ query: Extended });
    `);

    const converter = new ZodSchemaConverter(root);
    converter.convertZodSchemaToOpenApi("Envelope", "body");
    expect(converter.getSchemaReferenceName("Envelope", "response")).toBe("EnvelopeOutput");

    const schemas = converter.getProcessedSchemas();
    expect(schemas.Extended?.required).toEqual(["q"]);
    expect(schemas.ExtendedOutput?.required).toEqual(["page", "q"]);
    expect(schemas.Envelope?.properties?.query).toEqual({
      $ref: "#/components/schemas/Extended",
    });
    expect(schemas.EnvelopeOutput?.properties?.query).toEqual({
      $ref: "#/components/schemas/ExtendedOutput",
    });
  });

  it("splits a .meta({ id }) schema under its id without a conflict warning", () => {
    const root = setup(`
      import { z } from "zod";
      export const prefsSchema = z
        .object({ email: z.boolean().default(true) })
        .meta({ id: "Preferences" });
    `);

    const converter = new ZodSchemaConverter(root);
    converter.convertZodSchemaToOpenApi("prefsSchema", "body");
    expect(converter.getSchemaReferenceName("prefsSchema", "body")).toBe("Preferences");
    expect(converter.getSchemaReferenceName("prefsSchema", "response")).toBe("PreferencesOutput");

    const schemas = converter.getProcessedSchemas();
    expect(schemas.Preferences?.required).toBeUndefined();
    expect(schemas.PreferencesOutput?.required).toEqual(["email"]);
    expect(schemas.prefsSchema).toBeUndefined();
  });

  it("splits a z.infer type alias the same way as its schema", () => {
    const root = setup(`
      import { z } from "zod";
      export const taskSchema = z.object({ status: z.string().default("open") });
      export type Task = z.infer<typeof taskSchema>;
    `);

    const converter = new ZodSchemaConverter(root);
    converter.convertZodSchemaToOpenApi("Task", "response");
    expect(converter.getSchemaReferenceName("Task", "response")).toBe("TaskOutput");
    expect(converter.getSchemaReferenceName("Task", "body")).toBe("Task");

    const schemas = converter.getProcessedSchemas();
    expect(schemas.Task?.required).toBeUndefined();
    expect(schemas.TaskOutput?.required).toEqual(["status"]);
  });
});
