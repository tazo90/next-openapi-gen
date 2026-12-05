import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as t from "@babel/types";
import { afterEach, describe, expect, it } from "vitest";

import { resolveUtilityTypeReference } from "@workspace/openapi-core/schema/typescript/utility-types.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/utils.js";

function createContext(overrides: Record<string, any> = {}) {
  return {
    currentFilePath: "/virtual/schema.ts",
    contentType: "response",
    importMap: {},
    typeDefinitions: {},
    fileAccess: {
      readFileSync: () => "",
    },
    resolveImportPath: () => null,
    resolveTSNodeType: (node: any) => {
      if (t.isTSStringKeyword(node)) return { type: "string" };
      if (t.isTSNumberKeyword(node)) return { type: "number" };
      if (t.isTSTypeReference(node) && t.isIdentifier(node.typeName)) {
        return { $ref: `#/components/schemas/${node.typeName.name}` };
      }
      return { type: "object" };
    },
    findSchemaDefinition: () => ({}),
    collectImports: () => {},
    collectTypeDefinitions: () => {},
    collectAllExportedDefinitions: () => {},
    extractFunctionReturnType: (node: any) => node.returnType?.typeAnnotation ?? null,
    extractFunctionParameters: (node: any) => node.params ?? [],
    extractKeysFromLiteralType: () => [],
    resolveGenericType: () => ({ type: "object", properties: { wrapped: { type: "string" } } }),
    processingTypes: new Set<string>(),
    findTypeDefinition: () => {},
    resolveType: (typeName: string) => ({ $ref: `#/components/schemas/${typeName}` }),
    setResolvingPickOmitBase: () => {},
    ...overrides,
  };
}

describe("TypeScript utility type helpers", () => {
  const roots: string[] = [];

  afterEach(() => {
    roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
  });

  it("resolves ReturnType and Parameters from local definitions", () => {
    const source = parseTypeScriptFile(`
      function loadName(): string {
        return "name";
      }
      function setCount(value: number, label: string) {
        return value;
      }
    `);
    const loadName = source.program.body[0];
    const setCount = source.program.body[1];

    const context = createContext({
      typeDefinitions: {
        loadName: loadName,
        setCount: setCount,
      },
      findSchemaDefinition: () => ({}),
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("loadName"))]),
        ),
        context,
      ),
    ).toEqual({ type: "string" });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("setCount"))]),
        ),
        context,
      ),
    ).toEqual({
      type: "array",
      prefixItems: [{ type: "number" }, { type: "string" }],
      items: false,
      minItems: 2,
      maxItems: 2,
    });
  });

  it("resolves imported utility functions and pick/omit branches", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-utility-types-"));
    roots.push(root);

    const importedFile = path.join(root, "helpers.ts");
    fs.writeFileSync(importedFile, "function importedName(): string { return 'x'; }");
    const importedAst = parseTypeScriptFile(fs.readFileSync(importedFile, "utf8"));

    const context = createContext({
      currentFilePath: path.join(root, "schema.ts"),
      importMap: {
        [path.join(root, "schema.ts")]: {
          importedName: "./helpers",
        },
      },
      fileAccess: {
        readFileSync: (filePath: string) => fs.readFileSync(filePath, "utf8"),
      },
      resolveImportPath: () => importedFile,
      collectTypeDefinitions: (_ast: any, schemaName: string, filePath?: string) => {
        if (schemaName === "importedName") {
          context.typeDefinitions.importedName = {
            node: importedAst.program.body[0],
            filePath,
          };
        }
      },
      extractKeysFromLiteralType: (node: any) => {
        if (t.isTSLiteralType(node) && t.isStringLiteral(node.literal)) {
          return [node.literal.value];
        }
        return [];
      },
      resolveTSNodeType: (node: any) => {
        if (t.isTSStringKeyword(node)) return { type: "string" };
        if (
          t.isTSTypeReference(node) &&
          t.isIdentifier(node.typeName) &&
          node.typeName.name === "Shape"
        ) {
          return {
            type: "object",
            properties: {
              a: { type: "string" },
              b: { type: "number" },
            },
          };
        }
        return { type: "object" };
      },
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("importedName"))]),
        ),
        context,
      ),
    ).toEqual({ type: "string" });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Pick"),
          t.tsTypeParameterInstantiation([
            t.tsTypeReference(t.identifier("Shape")),
            t.tsLiteralType(t.stringLiteral("a")),
          ]),
        ),
        context,
      ),
    ).toEqual({
      type: "object",
      properties: {
        a: { type: "string" },
      },
    });
  });

  it("handles fallback utility branches and generic references", () => {
    const context = createContext({
      processingTypes: new Set(["Loop"]),
      typeDefinitions: {
        Wrapper: {
          node: t.tsTypeAliasDeclaration(
            t.identifier("Wrapper"),
            t.tsTypeParameterDeclaration([t.tsTypeParameter(undefined, undefined, "T")]),
            t.tsTypeLiteral([]),
          ),
        },
      },
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string" });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Wrapper"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({
      type: "object",
      properties: {
        wrapped: { type: "string" },
      },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Loop"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({
      $ref: "#/components/schemas/Loop",
    });
  });

  it("covers null identifiers and utility fallbacks", () => {
    const context = createContext();

    expect(resolveUtilityTypeReference({ typeName: null }, context)).toBeNull();
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(t.identifier("Partial"), t.tsTypeParameterInstantiation([])),
        context,
      ),
    ).toEqual({ type: "object" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(t.identifier("Awaited"), t.tsTypeParameterInstantiation([])),
        context,
      ),
    ).toEqual({});
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "array", items: { type: "object" } });
  });

  it("covers missing ReturnType and Pick/Omit fallback branches", () => {
    const context = createContext({
      resolveTSNodeType: () => ({ type: "fallback" }),
      extractFunctionReturnType: () => null,
      findSchemaDefinition: () => ({}),
      typeDefinitions: {
        Shape: {
          node: t.tsTypeAliasDeclaration(t.identifier("Shape"), undefined, t.tsTypeLiteral([])),
        },
      },
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(t.identifier("ReturnType"), t.tsTypeParameterInstantiation([])),
        context,
      ),
    ).toEqual({ type: "object" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([
            t.tsTypeQuery(t.tsQualifiedName(t.identifier("ns"), t.identifier("fn"))),
          ]),
        ),
        context,
      ),
    ).toEqual({ type: "object" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Pick"),
          t.tsTypeParameterInstantiation([t.tsTypeReference(t.identifier("Shape"))]),
        ),
        context,
      ),
    ).toEqual({ type: "fallback" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(t.identifier("Omit"), t.tsTypeParameterInstantiation([])),
        context,
      ),
    ).toEqual({ type: "object" });
  });

  it("covers additional utility fallbacks and imported lookups", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-utility-fallbacks-"));
    roots.push(root);
    const importedFile = path.join(root, "helpers.ts");
    fs.writeFileSync(
      importedFile,
      [
        "export function noReturn(value: string) {",
        "  return value;",
        "}",
        "export function noArgs() {}",
      ].join("\n"),
    );

    const readContext = createContext({
      currentFilePath: path.join(root, "schema.ts"),
      importMap: {
        [path.join(root, "schema.ts")]: {
          noReturn: "./helpers",
          noArgs: "./helpers",
        },
      },
      fileAccess: {
        readFileSync: (filePath: string) => fs.readFileSync(filePath, "utf8"),
      },
      resolveImportPath: () => importedFile,
      collectImports: () => {},
      collectTypeDefinitions: (ast: any, schemaName: string, filePath?: string) => {
        const node = ast.program.body.find((candidate: any) => {
          if (candidate.id && t.isIdentifier(candidate.id, { name: schemaName })) {
            return true;
          }

          return (
            t.isExportNamedDeclaration(candidate) &&
            candidate.declaration &&
            "id" in candidate.declaration &&
            candidate.declaration.id &&
            t.isIdentifier(candidate.declaration.id, { name: schemaName })
          );
        });
        if (node) {
          readContext.typeDefinitions[schemaName] = {
            node: t.isExportNamedDeclaration(node) ? node.declaration : node,
            filePath,
          };
        }
      },
      collectAllExportedDefinitions: () => {},
      extractFunctionReturnType: () => null,
      extractFunctionParameters: () => [],
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("noReturn"))]),
        ),
        readContext,
      ),
    ).toEqual({ type: "object" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("noArgs"))]),
        ),
        readContext,
      ),
    ).toEqual({
      type: "array",
      maxItems: 0,
    });

    const fallbackContext = createContext({
      resolveTSNodeType: () => ({ type: "fallback" }),
      findTypeDefinition: () => {
        fallbackContext.typeDefinitions.MissingGeneric = undefined;
      },
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([
            t.tsTypeQuery(t.tsQualifiedName(t.identifier("ns"), t.identifier("fn"))),
          ]),
        ),
        fallbackContext,
      ),
    ).toEqual({ type: "array", items: { type: "object" } });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Pick"),
          t.tsTypeParameterInstantiation([
            t.tsTypeReference(t.identifier("Shape")),
            t.tsLiteralType(t.stringLiteral("missing")),
          ]),
        ),
        fallbackContext,
      ),
    ).toEqual({
      type: "fallback",
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("MissingGeneric"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        fallbackContext,
      ),
    ).toEqual({
      $ref: "#/components/schemas/MissingGeneric",
    });
  });

  it("prefers generic declarations from the current file over conflicting indexed symbols", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-utility-generic-preference-"));
    roots.push(root);

    const schemaFile = path.join(root, "schema.ts");
    fs.writeFileSync(
      schemaFile,
      [
        "export interface ApiResponse<T> {",
        "  success: boolean;",
        "  data: T;",
        "  timestamp: string;",
        "}",
      ].join("\n"),
    );

    const context = createContext({
      currentFilePath: schemaFile,
      fileAccess: {
        readFileSync: (filePath: string) => fs.readFileSync(filePath, "utf8"),
      },
      typeDefinitions: {
        ApiResponse: {
          node: t.tsUnionType([t.tsStringKeyword(), t.tsNumberKeyword()]),
          filePath: "/virtual/conflict.ts",
        },
      },
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ApiResponse"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({
      type: "object",
      properties: {
        wrapped: { type: "string" },
      },
    });
  });

  it("covers leftover utility types without type arguments", () => {
    const context = createContext({
      resolveTSNodeType: (node: any) => {
        if (t.isTSStringKeyword(node)) {
          return { type: "string", enum: ["Ada", ""] };
        }
        return { type: "object" };
      },
    });

    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("InstanceType")), context),
    ).toEqual({});
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Awaited")), context),
    ).toEqual({});
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Readonly")), context),
    ).toEqual({
      type: "object",
    });
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Partial")), context),
    ).toEqual({
      type: "object",
    });
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Exclude")), context),
    ).toEqual({});
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Uppercase")), context),
    ).toEqual({
      type: "string",
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Capitalize"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", enum: ["Ada", ""] });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Uncapitalize"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", enum: ["ada", ""] });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Lowercase"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", enum: ["ada", ""] });
  });

  it("covers leftover imported ReturnType resolve misses", () => {
    const sourceFile = path.join("/virtual", "schema.ts");
    const missingImport = createContext({
      currentFilePath: sourceFile,
      importMap: {
        [path.normalize(sourceFile)]: {
          otherName: "./helpers",
        },
      },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("importedName"))]),
        ),
        missingImport,
      ),
    ).toEqual({ type: "object" });

    const unresolved = createContext({
      currentFilePath: sourceFile,
      importMap: {
        [path.normalize(sourceFile)]: {
          importedName: "./helpers",
        },
      },
      resolveImportPath: () => null,
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("importedName"))]),
        ),
        unresolved,
      ),
    ).toEqual({ type: "object" });

    const unreadable = createContext({
      currentFilePath: sourceFile,
      importMap: {
        [path.normalize(sourceFile)]: {
          importedName: "./helpers",
        },
      },
      resolveImportPath: () => "/virtual/helpers.ts",
      fileAccess: {
        readFileSync: () => {
          throw new Error("missing");
        },
      },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("importedName"))]),
        ),
        unreadable,
      ),
    ).toEqual({ type: "object" });
  });

  it("covers leftover Parameters, Pick/Omit, and generic resolve sides", () => {
    const context = createContext({
      typeDefinitions: {
        noReturn: { params: [] },
        withParams: {
          params: [{ typeAnnotation: { typeAnnotation: t.tsNumberKeyword() } }, { name: "bare" }],
        },
        Box: {
          node: t.tsTypeAliasDeclaration(
            t.identifier("Box"),
            t.tsTypeParameterDeclaration([t.tsTypeParameter(undefined, undefined, "T")]),
            t.tsTypeLiteral([]),
          ),
        },
      },
      extractFunctionReturnType: () => null,
      extractKeysFromLiteralType: () => ["id", "missing"],
      resolveTSNodeType: (node: any) => {
        if (t.isTSTypeLiteral(node) || t.isTSTypeReference(node)) {
          return {
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" } },
          };
        }
        if (t.isTSStringKeyword(node)) {
          return { type: "string", nullable: true, enum: ["a", "b"] };
        }
        if (t.isTSNumberKeyword(node)) {
          return { type: "number" };
        }
        return { type: "object" };
      },
    });

    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("ReturnType")), context),
    ).toEqual({
      type: "object",
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", nullable: true, enum: ["a", "b"] });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([
            t.tsTypeQuery(t.tsQualifiedName(t.identifier("ns"), t.identifier("fn"))),
          ]),
        ),
        context,
      ),
    ).toEqual({ type: "object" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("ReturnType"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("noReturn"))]),
        ),
        context,
      ),
    ).toEqual({ type: "object" });

    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Parameters")), context),
    ).toEqual({
      type: "array",
      items: { type: "object" },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("missingFn"))]),
        ),
        context,
      ),
    ).toEqual({ type: "array", items: { type: "object" } });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("noReturn"))]),
        ),
        context,
      ),
    ).toEqual({ type: "array", maxItems: 0 });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Parameters"),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier("withParams"))]),
        ),
        context,
      ),
    ).toMatchObject({
      type: "array",
      prefixItems: [{ type: "number" }, { type: "any" }],
    });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Pick"),
          t.tsTypeParameterInstantiation([
            t.tsTypeLiteral([]),
            t.tsLiteralType(t.stringLiteral("id")),
          ]),
        ),
        context,
      ),
    ).toEqual({
      type: "object",
      properties: { id: { type: "string" } },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Omit"),
          t.tsTypeParameterInstantiation([
            t.tsTypeLiteral([]),
            t.tsLiteralType(t.stringLiteral("id")),
          ]),
        ),
        context,
      ),
    ).toEqual({
      type: "object",
      properties: { name: { type: "string" } },
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Pick"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", nullable: true, enum: ["a", "b"] });

    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Required"),
          t.tsTypeParameterInstantiation([t.tsTypeLiteral([])]),
        ),
        context,
      ),
    ).toMatchObject({ required: ["id", "name"] });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("NonNullable"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "string", enum: ["a", "b"] });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Exclude"),
          t.tsTypeParameterInstantiation([
            t.tsNumberKeyword(),
            t.tsLiteralType(t.stringLiteral("a")),
          ]),
        ),
        context,
      ),
    ).toEqual({ type: "number" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Box"),
          t.tsTypeParameterInstantiation([t.tsStringKeyword()]),
        ),
        context,
      ),
    ).toEqual({ type: "object", properties: { wrapped: { type: "string" } } });
    expect(
      resolveUtilityTypeReference(t.tsTypeReference(t.identifier("Loop")), {
        ...context,
        processingTypes: new Set(["Loop"]),
      }),
    ).toEqual({ $ref: "#/components/schemas/Loop" });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(t.tsQualifiedName(t.identifier("ns"), t.identifier("User"))),
        context,
      ),
    ).toBeNull();
  });

  it("applies Exclude and Extract to unions that mix literals with other members", () => {
    const union = {
      anyOf: [
        { type: "string", enum: ["approved", "draft"] },
        { type: "object", properties: { reason: { type: "string" } } },
      ],
      nullable: true,
    };
    const context = createContext({
      resolveTSNodeType: () => structuredClone(union),
      extractKeysFromLiteralType: () => ["approved"],
    });
    const call = (name: string) =>
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier(name),
          t.tsTypeParameterInstantiation([
            t.tsTypeReference(t.identifier("Status")),
            t.tsLiteralType(t.stringLiteral("approved")),
          ]),
        ),
        context,
      );

    expect(call("Exclude")).toEqual({
      anyOf: [
        { type: "string", enum: ["draft"] },
        { type: "object", properties: { reason: { type: "string" } } },
      ],
      nullable: true,
    });
    expect(call("Extract")).toEqual({ type: "string", enum: ["approved"], nullable: true });

    const oneOfContext = createContext({
      resolveTSNodeType: () => ({
        oneOf: [{ type: "string", enum: ["approved"] }, { type: "number" }],
      }),
      extractKeysFromLiteralType: () => ["approved"],
    });
    expect(
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier("Exclude"),
          t.tsTypeParameterInstantiation([t.tsNumberKeyword(), t.tsNumberKeyword()]),
        ),
        oneOfContext,
      ),
    ).toEqual({ type: "number" });
  });

  it("keeps the base type's required keys through Pick and Omit", () => {
    const context = createContext({
      resolveTSNodeType: () => ({
        type: "object",
        properties: { q: { type: "string" }, page: { type: "number" }, extra: { type: "string" } },
        required: ["q", "extra"],
      }),
      extractKeysFromLiteralType: () => ["q", "page"],
    });
    const call = (name: string) =>
      resolveUtilityTypeReference(
        t.tsTypeReference(
          t.identifier(name),
          t.tsTypeParameterInstantiation([t.tsStringKeyword(), t.tsStringKeyword()]),
        ),
        context,
      );

    expect(call("Pick")).toEqual({
      type: "object",
      properties: { q: { type: "string" }, page: { type: "number" } },
      required: ["q"],
    });
    expect(call("Omit")).toEqual({
      type: "object",
      properties: { extra: { type: "string" } },
      required: ["extra"],
    });
  });
});
