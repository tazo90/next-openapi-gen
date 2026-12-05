import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

type MockFn = (...args: unknown[]) => unknown;

import {
  createTempProject,
  withProjectCwd,
  writeAppRoute,
  writeOpenApiTemplate,
} from "../../../helpers/test-project.js";

async function loadGenerateModule(
  spinner: {
    start: ReturnType<typeof vi.fn>;
    succeed: ReturnType<typeof vi.fn>;
    fail?: ReturnType<typeof vi.fn>;
  },
  setupMocks?: () => void,
) {
  vi.resetModules();
  vi.doMock("ora", () => ({
    default: vi.fn<MockFn>(() => spinner),
  }));
  setupMocks?.();

  return await import("@workspace/openapi-cli/cli/commands/generate.js");
}

describe("generate command", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("writes an OpenAPI document using the configured output path", async () => {
    const project = createTempProject("nxog-generate-");
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };

    try {
      writeOpenApiTemplate(project.root);
      writeAppRoute(
        project.root,
        ["users"],
        `import { z } from "zod";

export const UsersResponse = z.object({
  items: z.array(z.object({ id: z.string() })),
});

/**
 * List users
 * @openapi
 * @response UsersResponse
 */
export async function GET() {}
`,
      );

      const spec = await withProjectCwd(project.root, async () => {
        const { generate } = await loadGenerateModule(spinner);

        await generate({ template: "next.openapi.json" });

        const outputPath = path.join(project.root, "public", "openapi.json");
        return JSON.parse(fs.readFileSync(outputPath, "utf8")) as {
          info: { title: string };
          paths: Record<string, Record<string, { operationId: string }>>;
          components: { schemas: Record<string, unknown> };
        };
      });

      expect(spec.info.title).toBe("API Documentation");
      expect(spec.paths["/users"]?.get?.operationId).toBe("get-users");
      expect(spec.components.schemas).toHaveProperty("UsersResponse");
    } finally {
      project.cleanup();
    }
  });

  it("uses the default template path when no template option is provided", async () => {
    const project = createTempProject("nxog-generate-default-template-");
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };

    try {
      writeOpenApiTemplate(project.root);
      await withProjectCwd(project.root, async () => {
        const { generate } = await loadGenerateModule(spinner);

        await generate({});
      });

      expect(fs.existsSync(path.join(project.root, "public", "openapi.json"))).toBe(true);
    } finally {
      project.cleanup();
    }
  });

  it("discovers typed config files when no template option is provided", async () => {
    const project = createTempProject("nxog-generate-typed-config-");
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };

    try {
      fs.writeFileSync(
        path.join(project.root, "next-openapi.config.js"),
        `export default {
          openapi: "3.0.0",
          info: {
            title: "Typed Config",
            version: "1.0.0"
          },
          apiDir: "./src/app/api",
          schemaDir: "./src",
          schemaType: "typescript",
          docsUrl: "api-docs",
          ui: "scalar",
          outputDir: "./public",
          outputFile: "openapi.json",
          includeOpenApiRoutes: false,
          debug: false
        };`,
      );
      writeAppRoute(
        project.root,
        ["orders"],
        `export type OrderResponse = {
  id: string;
};

/**
 * List orders
 * @openapi
 * @response OrderResponse
 */
export async function GET() {}`,
      );
      const spec = await withProjectCwd(project.root, async () => {
        const { generate } = await loadGenerateModule(spinner);

        await generate({});

        const outputPath = path.join(project.root, "public", "openapi.json");
        return JSON.parse(fs.readFileSync(outputPath, "utf8")) as {
          info: { title: string };
          paths: Record<string, Record<string, { operationId: string }>>;
        };
      });

      expect(spec.info.title).toBe("Typed Config");
      expect(spec.paths["/orders"]?.get?.operationId).toBe("get-orders");
    } finally {
      project.cleanup();
    }
  });

  it("propagates generation errors before reporting success", async () => {
    const project = createTempProject("nxog-generate-missing-template-");
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
      fail: vi.fn<MockFn>(),
    };

    try {
      await withProjectCwd(project.root, async () => {
        const { generate } = await loadGenerateModule(spinner);

        await expect(generate({ template: "missing.openapi.json" })).rejects.toThrow(
          "Config file not found",
        );
      });
      expect(spinner.succeed).not.toHaveBeenCalled();
    } finally {
      project.cleanup();
    }
  });

  it("starts the watcher when watch mode is enabled", async () => {
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
      info: vi.fn<MockFn>(),
    };
    const generateProject = vi.fn<MockFn>(async () => ({
      artifacts: [],
      diagnostics: [],
      diagnosticsFailOn: "never",
      outputFile: "/tmp/openapi.json",
    }));
    const watchProject = vi.fn<MockFn>(async () => vi.fn<MockFn>());

    const { generate } = await loadGenerateModule(spinner, () => {
      vi.doMock("@workspace/openapi-core", () => ({
        generateProject,
        watchProject,
      }));
    });

    await generate({
      config: "openapi-gen.config.ts",
      watch: true,
    });

    expect(generateProject).not.toHaveBeenCalled();
    expect(watchProject).toHaveBeenCalledWith(
      expect.objectContaining({
        configPath: "openapi-gen.config.ts",
      }),
    );
  });

  it("prints grouped diagnostics and fails on warning when requested", async () => {
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };
    const generateProject = vi.fn<MockFn>(async () => ({
      artifacts: [],
      diagnostics: [
        {
          code: "missing-query-params-type",
          severity: "warning",
          message: "Query parameters were inferred from searchParams usage.",
          filePath: "/tmp/app/api/search/route.ts",
          routePath: "/search",
        },
      ],
      diagnosticsFailOn: "never",
      outputFile: "/tmp/openapi.json",
    }));
    const watchProject = vi.fn<MockFn>();
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const { generate } = await loadGenerateModule(spinner, () => {
      vi.doMock("@workspace/openapi-core", () => ({
        generateProject,
        watchProject,
      }));
    });

    await expect(generate({ failOn: "warning" })).rejects.toThrow(
      "OpenAPI generation failed because diagnostics matched --fail-on warning.",
    );
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining("missing-query-params-type"));
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining("warning: 1"));
  });

  it("prints each diagnostic with its file, line and schema", async () => {
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };
    const schemaFile = path.join(process.cwd(), "src", "schemas", "billing.ts");
    const generateProject = vi.fn<MockFn>(async () => ({
      artifacts: [],
      diagnostics: [
        {
          code: "unknown-zod-method",
          severity: "warning",
          message: 'Unknown Zod chain method "exclude" was ignored.',
          filePath: schemaFile,
          metadata: { name: "exclude", line: 82, schema: "customerPortalQuoteSchema" },
        },
        {
          code: "schema-not-found",
          severity: "warning",
          message: 'No schema definition found for "Invoice".',
          filePath: "src/app/api/invoices/route.ts",
          routePath: "/invoices",
          metadata: { typeName: "Invoice" },
        },
        {
          code: "schema-dir-empty",
          severity: "info",
          message: "No schema files found.",
          filePath: path.resolve(process.cwd(), "..", "elsewhere"),
        },
      ],
      diagnosticsFailOn: "never",
      outputFile: "/tmp/openapi.json",
    }));
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const { generate } = await loadGenerateModule(spinner, () => {
      vi.doMock("@workspace/openapi-core", () => ({
        generateProject,
        watchProject: vi.fn<MockFn>(),
      }));
    });

    await generate({});
    const output = writeSpy.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(output).toContain(
      `    - unknown-zod-method ${path.join("src", "schemas", "billing.ts")}:82 [customerPortalQuoteSchema]: Unknown Zod chain method "exclude" was ignored.`,
    );
    expect(output).toContain(
      '    - schema-not-found src/app/api/invoices/route.ts /invoices [Invoice]: No schema definition found for "Invoice".',
    );
    expect(output).toContain(
      `    - schema-dir-empty ${path.resolve(process.cwd(), "..", "elsewhere")}: No schema files found.`,
    );
  });

  it("fails on error diagnostics and ignores them when fail-on is never", async () => {
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };
    const generateProject = vi.fn<MockFn>(async () => ({
      artifacts: [{ path: "/tmp/openapi.json" }],
      diagnostics: [
        {
          code: "invalid-response",
          severity: "error",
          message: "Response schema is missing.",
        },
        {
          code: "inferred-query",
          severity: "info",
          message: "Query parameters were inferred.",
        },
      ],
      diagnosticsFailOn: "error",
      outputFile: "/tmp/openapi.json",
    }));

    const { generate } = await loadGenerateModule(spinner, () => {
      vi.doMock("@workspace/openapi-core", () => ({
        generateProject,
        watchProject: vi.fn<MockFn>(),
      }));
    });

    await expect(generate({ failOn: "error" })).rejects.toThrow(
      "OpenAPI generation failed because diagnostics matched --fail-on error.",
    );
    await expect(generate({ failOn: "never" })).resolves.toBeUndefined();
  });

  it("treats missing diagnostics as empty and rejects unknown fail-on values", async () => {
    const spinner = {
      start: vi.fn<MockFn>().mockReturnThis(),
      succeed: vi.fn<MockFn>(),
    };
    const generateProject = vi.fn<MockFn>(async () => ({
      artifacts: [{ path: "/tmp/openapi.json" }],
      diagnosticsFailOn: "never",
      outputFile: "/tmp/openapi.json",
    }));

    const { generate } = await loadGenerateModule(spinner, () => {
      vi.doMock("@workspace/openapi-core", () => ({
        generateProject,
        watchProject: vi.fn<MockFn>(),
      }));
    });

    await expect(generate({})).resolves.toBeUndefined();
    await expect(generate({ failOn: "info" as never })).rejects.toThrow(
      "OpenAPI generation failed because diagnostics matched --fail-on info.",
    );
  });
});
