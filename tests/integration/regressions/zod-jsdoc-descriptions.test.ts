import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ZodSchemaConverter } from "@workspace/openapi-core/schema/zod/zod-converter.js";

const roots: string[] = [];

function createConverter(source: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-zod-jsdoc-"));
  roots.push(root);
  fs.writeFileSync(path.join(root, "schemas.ts"), source.trim());
  return new ZodSchemaConverter(root);
}

describe("JSDoc comments on Zod schemas", () => {
  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses schema and property JSDoc as description when Zod sets none", () => {
    const converter = createConverter(`
      import { z } from "zod";

      /** A postal address. */
      export const AddressSchema = z.object({ city: z.string() });

      /**
       * A customer of the shop.
       *
       * Customers are scoped to one organization.
       * @internal-note not part of the description
       */
      export const CustomerSchema = z.object({
        /** Stable identifier. */
        id: z.string().uuid(),
        // A line comment is an implementation note, not documentation.
        name: z.string(),
        /** Where invoices go. */
        address: AddressSchema,
        /** Explicit descriptions win. */
        email: z.string().email().describe("Primary email"),
        /** Meta descriptions win too. */
        phone: z.string().meta({ description: "Phone number" }).optional(),
        /** Optional nickname. */
        nickname: z.string().optional(),
      });
    `);

    const customer = converter.convertZodSchemaToOpenApi("CustomerSchema");

    expect(customer?.description).toBe(
      "A customer of the shop.\n\nCustomers are scoped to one organization.",
    );
    expect(customer?.properties?.id).toMatchObject({ description: "Stable identifier." });
    expect(customer?.properties?.name).toEqual({ type: "string" });
    expect(customer?.properties?.address).toEqual({
      allOf: [{ $ref: "#/components/schemas/AddressSchema" }],
      description: "Where invoices go.",
    });
    expect(customer?.properties?.email?.description).toBe("Primary email");
    expect(customer?.properties?.phone?.description).toBe("Phone number");
    expect(customer?.properties?.nickname).toEqual({
      type: "string",
      description: "Optional nickname.",
    });
    expect(customer?.required).toEqual(["id", "name", "address", "email"]);
    expect(converter.convertZodSchemaToOpenApi("AddressSchema")?.description).toBe(
      "A postal address.",
    );
  });

  it("keeps an explicit `.describe()` on the schema over its JSDoc", () => {
    const converter = createConverter(`
      import { z } from "zod";

      /** From JSDoc. */
      export const TagSchema = z.string().describe("From Zod");
    `);

    expect(converter.convertZodSchemaToOpenApi("TagSchema")?.description).toBe("From Zod");
  });

  it("prefers JSDoc over a description inherited from a referenced schema", () => {
    const converter = createConverter(`
      import { z } from "zod";
      import * as zm from "zod/mini";

      /** A base entity. */
      export const BaseSchema = z.object({ id: z.string() }).describe("Base entity");

      /** A user, extending the base entity. */
      export const UserSchema = BaseSchema.extend({
        /** Display name. */
        name: zm.optional(zm.string().check(zm.describe("Name from Zod"))),
      });
    `);

    const user = converter.convertZodSchemaToOpenApi("UserSchema");
    expect(user?.description).toBe("A user, extending the base entity.");
    expect(user?.properties?.name?.description).toBe("Name from Zod");
    expect(converter.convertZodSchemaToOpenApi("BaseSchema")?.description).toBe("Base entity");
  });

  it("ignores comments made only of tags", () => {
    const converter = createConverter(`
      import { z } from "zod";

      /** @deprecated use TagSchema */
      export const LabelSchema = z.string();
    `);

    expect(converter.convertZodSchemaToOpenApi("LabelSchema")).toEqual({ type: "string" });
  });
});
