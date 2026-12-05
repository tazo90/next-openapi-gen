import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  getModuleQualifier,
  SchemaComponentNames,
} from "@workspace/openapi-core/shared/schema-component-names.js";

const root = path.resolve("/project");
const apiDir = path.join(root, "src/app/api");
const schemaDir = path.join(root, "src/schemas");

describe("getModuleQualifier", () => {
  it("names a module by its path below the deepest root that contains it", () => {
    expect(getModuleQualifier(path.join(apiDir, "others/[otherId]/route.ts"), [apiDir])).toBe(
      "OthersOtherId",
    );
    expect(getModuleQualifier(path.join(schemaDir, "catalog.ts"), [root, schemaDir])).toBe(
      "Catalog",
    );
    expect(getModuleQualifier(path.join(schemaDir, "tasks/types.ts"), [schemaDir])).toBe("Tasks");
    expect(getModuleQualifier(path.join(schemaDir, "index.ts"), [schemaDir])).toBe("Index");
    expect(getModuleQualifier(path.join(schemaDir, "date-time.schema.ts"), [schemaDir])).toBe(
      "DateTimeSchema",
    );
  });

  it("falls back to the working directory for modules outside every root", () => {
    expect(getModuleQualifier(path.join(process.cwd(), "lib/sync/schemas.ts"), [apiDir])).toBe(
      "LibSync",
    );
  });
});

describe("SchemaComponentNames", () => {
  const billing = path.join(schemaDir, "billing.ts");
  const catalog = path.join(schemaDir, "catalog.ts");

  it("keeps the name for the first declaration and qualifies later ones", () => {
    const names = new SchemaComponentNames([schemaDir]);

    expect(names.claim(billing, "currencySchema")).toBe("currencySchema");
    expect(names.claim(catalog, "currencySchema")).toBe("currencySchema_Catalog");
    expect(names.claim(billing, "currencySchema")).toBe("currencySchema");
    expect(names.getDeclaration("currencySchema_Catalog")).toEqual({
      filePath: catalog,
      localName: "currencySchema",
    });
  });

  it("adds a counter when two modules get the same qualifier", () => {
    const names = new SchemaComponentNames([schemaDir]);

    names.claim(billing, "input");
    expect(names.claim(path.join(schemaDir, "a/catalog.ts"), "input")).toBe("input_ACatalog");
    expect(names.claim(path.join(schemaDir, "a-catalog.ts"), "input")).toBe("input_ACatalog2");
  });

  it("merges a declaration into the plain name and frees its own", () => {
    const names = new SchemaComponentNames([schemaDir]);

    names.claim(billing, "isoDate");
    names.claim(catalog, "isoDate");
    names.mergeIntoPlainName(catalog, "isoDate");

    expect(names.get(catalog, "isoDate")).toBe("isoDate");
    expect(names.getDeclaration("isoDate_Catalog")).toBeUndefined();
    names.mergeIntoPlainName(billing, "isoDate");
    expect(names.get(billing, "isoDate")).toBe("isoDate");
  });

  it("restores names handed out earlier without taking names that are in use", () => {
    const names = new SchemaComponentNames([schemaDir]);
    names.claim(billing, "taken");

    names.restore([
      { componentName: "paramsSchema", filePath: catalog, localName: "paramsSchema" },
      { componentName: "taken", filePath: catalog, localName: "taken" },
    ]);

    expect(names.claim(billing, "paramsSchema")).toBe("paramsSchema_Billing");
    expect(names.get(catalog, "taken")).toBeUndefined();
  });
});
