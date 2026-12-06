import fs from "node:fs";
import path from "node:path";

import { generateProject, OpenApiGenerator } from "next-openapi-gen";
import { afterEach, describe, expect, it } from "vitest";

import {
  copyProjectFixture,
  getProjectFixturePath,
  materializeTemplateVariant,
  withProjectCwd,
  type TempProject,
} from "../../helpers/test-project.js";

const fixturePath = getProjectFixturePath("next", "app-router", "standard-schema");
// Zod 4 implements Standard JSON Schema. The fixture is copied out of the repo, so it gets a link.
const zodDir = fs.realpathSync(
  path.resolve(import.meta.dirname, "../../../packages/openapi-core/node_modules/zod"),
);

const projects: TempProject[] = [];

function copyFixture() {
  const project = copyProjectFixture(fixturePath);
  projects.push(project);
  fs.mkdirSync(path.join(project.root, "node_modules"));
  fs.symlinkSync(zodDir, path.join(project.root, "node_modules", "zod"), "dir");
  return project;
}

function generate(openapiVersion: "3.0" | "3.1") {
  const project = copyFixture();
  const templatePath = materializeTemplateVariant(project.root, openapiVersion, { cache: false });

  return withProjectCwd(project.root, () => {
    const generator = new OpenApiGenerator({ templatePath });
    const spec = generator.generate();
    return { spec, diagnostics: generator.getDiagnostics() };
  });
}

afterEach(() => {
  for (const project of projects.splice(0)) {
    project.cleanup();
  }
});

describe("Standard JSON Schema backend", () => {
  it("documents Zod 4 schemas through ~standard.jsonSchema", () => {
    const { spec, diagnostics } = generate("3.1");
    const schemas = spec.components?.schemas ?? {};

    expect(diagnostics.filter((diagnostic) => diagnostic.severity !== "info")).toEqual([]);

    // Requests use the input schema: defaults make fields optional.
    const createBody = spec.paths?.["/products"]?.post?.requestBody;
    expect(createBody).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/CreateProductSchema" } },
      },
    });
    expect(schemas.CreateProductSchema).toMatchObject({
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, description: "Display name" },
        price: { $ref: "#/components/schemas/Money" },
        tags: { type: "array", items: { type: "string" }, default: [] },
      },
      required: ["name", "price"],
    });

    // Responses use the output schema, which differs, so it gets its own component.
    expect(spec.paths?.["/products"]?.post?.responses?.["201"]).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/ProductSchemaOutput" } },
      },
    });
    expect(schemas.ProductSchemaOutput).toMatchObject({
      properties: {
        id: { type: "string", format: "uuid" },
        price: { $ref: "#/components/schemas/MoneyOutput" },
        discontinuedAt: { anyOf: expect.arrayContaining([{ type: "null" }]) },
      },
      required: expect.arrayContaining(["id", "tags", "discontinuedAt"]),
    });

    // `.meta({ id })` definitions are hoisted into components.
    expect(schemas.Money).toMatchObject({
      type: "object",
      description: "An amount in a currency",
      properties: { currency: { type: "string", minLength: 3, maxLength: 3 } },
    });
    expect(schemas.MoneyOutput).toMatchObject({ additionalProperties: false });

    // Recursive schemas point at their own component.
    expect(JSON.stringify(schemas.CategorySchemaOutput ?? schemas.CategorySchema)).toContain(
      '"$ref":"#/components/schemas/CategorySchema',
    );

    // Query parameters come from the input object.
    const parameters = spec.paths?.["/products"]?.get?.parameters ?? [];
    expect(parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "search", in: "query", required: false }),
        expect.objectContaining({
          name: "limit",
          in: "query",
          required: false,
          schema: expect.objectContaining({ type: "integer", minimum: 1, maximum: 100 }),
        }),
      ]),
    );

    // Other backends still resolve names Standard Schema does not own.
    expect(schemas.HealthStatus).toMatchObject({
      type: "object",
      properties: { ok: { type: "boolean" }, version: { type: "string" } },
    });
  });

  it("converts nullable output to OpenAPI 3.0", () => {
    const { spec } = generate("3.0");
    const product = spec.components?.schemas?.ProductSchemaOutput as {
      properties: Record<string, Record<string, unknown>>;
    };

    expect(product.properties.discontinuedAt).toMatchObject({ nullable: true });
    expect(JSON.stringify(product)).not.toContain('"type":"null"');
  });

  it("regenerates routes from the disk cache when an imported schema file changes", async () => {
    const project = copyFixture();
    materializeTemplateVariant(project.root, "3.1", {
      cache: true,
      generatedDir: ".openapi-cache",
    });
    const readMoney = () =>
      (
        JSON.parse(fs.readFileSync(path.join(project.root, "public", "openapi.json"), "utf8")) as {
          components: { schemas: Record<string, { description?: string }> };
        }
      ).components.schemas.Money;

    const first = await withProjectCwd(project.root, () => generateProject());
    expect(first.cached).toBe(false);
    expect(readMoney()?.description).toBe("An amount in a currency");

    // money.ts is only imported by catalog.ts, and names its component through `.meta({ id })`.
    const moneyFile = path.join(project.root, "src", "schemas", "money.ts");
    fs.writeFileSync(
      moneyFile,
      fs.readFileSync(moneyFile, "utf8").replace("An amount in a currency", "A price"),
    );

    const edited = await withProjectCwd(project.root, () => generateProject());
    expect(edited.cached).toBe(false);
    expect(readMoney()?.description).toBe("A price");
  });
});
