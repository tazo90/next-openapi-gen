import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { OpenApiGenerator, type Diagnostic, type OpenApiDocument } from "next-openapi-gen";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearTypeScriptProjectCache,
  getTypeScriptAdapter,
} from "@workspace/openapi-core/shared/typescript-project.js";
import { resolveTypeScriptRuntime } from "@workspace/openapi-core/shared/typescript-runtime.js";

import {
  copyProjectFixture,
  getProjectFixturePath,
  materializeTemplateVariant,
  withProjectCwd,
  type TempProject,
} from "../../helpers/test-project.js";

const require = createRequire(import.meta.url);
const fixturePath = getProjectFixturePath("next", "app-router", "ts-native-parity");

// TypeScript 7.0 ships the native API under `typescript/unstable/*`; 7.1 moved it to
// `typescript/sync` and `typescript/ast` and changed the snapshot and project shapes.
const nativeTypeScriptReleases = [
  { alias: "typescript-7.0", surface: "unstable", version: "7.0.2" },
  { alias: "typescript-7.1", surface: "stable", version: "7.1.2" },
] as const;

type GeneratedSpec = {
  diagnostics: Diagnostic[];
  spec: OpenApiDocument;
};

function linkTypeScript(projectRoot: string, packageName: string): void {
  const packageRoot = path.dirname(require.resolve(`${packageName}/package.json`));
  const nodeModulesDir = path.join(projectRoot, "node_modules");
  fs.mkdirSync(nodeModulesDir, { recursive: true });
  fs.symlinkSync(fs.realpathSync(packageRoot), path.join(nodeModulesDir, "typescript"), "junction");
}

function generate(project: TempProject): GeneratedSpec {
  const templatePath = materializeTemplateVariant(project.root, "3.1");
  return withProjectCwd(project.root, () => {
    const generator = new OpenApiGenerator({ templatePath });
    const spec = generator.generate();
    return { diagnostics: generator.getDiagnostics(), spec };
  });
}

describe("TypeScript native compiler API parity", () => {
  const projects: TempProject[] = [];

  afterEach(() => {
    clearTypeScriptProjectCache();
    projects.splice(0).forEach((project) => project.cleanup());
  });

  function generateWith(alias: string): GeneratedSpec & { routeFile: string } {
    const project = copyProjectFixture(fixturePath);
    projects.push(project);
    linkTypeScript(project.root, alias);
    return {
      ...generate(project),
      routeFile: path.join(project.root, "src", "app", "api", "items", "route.ts"),
    };
  }

  it.each(nativeTypeScriptReleases)(
    "loads the $surface native API from TypeScript $version",
    ({ alias, surface, version }) => {
      const { routeFile } = generateWith(alias);
      const runtime = resolveTypeScriptRuntime(routeFile);

      expect(runtime.version).toBe(version);
      expect(runtime.native?.surface).toBe(surface);
      expect(runtime.fallbackReason).toBeUndefined();
      expect(getTypeScriptAdapter(routeFile)).toMatchObject({ kind: "native", version });
    },
  );

  it.each(nativeTypeScriptReleases)(
    "resolves wrapper types and const-array enums through TypeScript $version",
    ({ alias }) => {
      const { diagnostics, spec } = generateWith(alias);

      expect(diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
        "typescript-checker-unavailable",
      );
      expect(spec.components?.schemas?.ItemListResponse).toMatchObject({
        type: "object",
        properties: {
          data: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                status: { type: "string", enum: ["active", "archived", "draft"] },
              },
            },
          },
          pagination: {
            type: "object",
            properties: {
              page: { type: "number" },
              pageSize: { type: "number" },
              total: { type: "number" },
            },
          },
        },
      });
      expect(
        spec.paths?.["/items/summary"]?.get?.responses?.["200"]?.content?.["application/json"]
          ?.schema,
      ).toMatchObject({
        type: "object",
        properties: {
          statuses: {
            type: "array",
            prefixItems: [
              { type: "string", enum: ["draft"] },
              { type: "string", enum: ["active"] },
              { type: "string", enum: ["archived"] },
            ],
          },
          total: { type: "number" },
        },
      });
    },
  );

  it("writes the same document on TypeScript 7.0 and 7.1", () => {
    const [typescript70, typescript71] = nativeTypeScriptReleases.map(
      ({ alias }) => generateWith(alias).spec,
    );

    expect(typescript71).toEqual(typescript70);
  });

  it("reports an error diagnostic instead of silently dropping checker-backed schemas", () => {
    const project = copyProjectFixture(fixturePath);
    projects.push(project);
    // A TypeScript release outside the supported range has no checker the generator can use.
    const typescriptRoot = path.join(project.root, "node_modules", "typescript");
    fs.mkdirSync(typescriptRoot, { recursive: true });
    fs.writeFileSync(
      path.join(typescriptRoot, "package.json"),
      JSON.stringify({ name: "typescript", version: "8.0.0" }),
    );

    const { diagnostics, spec } = generate(project);

    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "typescript-checker-unavailable",
        severity: "error",
        message: expect.stringContaining("the generated document is incomplete"),
        metadata: expect.objectContaining({ typescriptVersion: "8.0.0" }),
      }),
    );
    expect(
      spec.paths?.["/items/summary"]?.get?.responses?.["200"]?.content?.["application/json"],
    ).toBeUndefined();
  });
});
