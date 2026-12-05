import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CallExpressionRouteSource,
  convertCallExpressionPath,
  expandCallExpressionPath,
} from "@workspace/openapi-core/frameworks/shared/call-expression-route-source.js";
import { logger } from "@workspace/openapi-core/shared/logger.js";
import { FrameworkKind } from "@workspace/openapi-core/shared/types.js";
import type { ResolvedOpenApiConfig } from "@workspace/openapi-core/shared/types.js";

describe("CallExpressionRouteSource", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    tempDirs.splice(0).forEach((tempDir) => fs.rmSync(tempDir, { recursive: true, force: true }));
  });

  it("discovers Hono method calls, on(), basePath, and imported mounts", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-hono-"));
    tempDirs.push(tempDir);
    const appPath = path.join(tempDir, "app.ts");
    const usersPath = path.join(tempDir, "users.ts");
    fs.writeFileSync(
      usersPath,
      `import { Hono } from "hono";
const users = new Hono();
/** @openapi */
users.get("/:id", (c) => c.json({ id: c.req.param("id") }));
export { users };
`,
    );
    fs.writeFileSync(
      appPath,
      `import { Hono } from "hono";
import { users } from "./users";
const app = new Hono().basePath("/api");
/** List health */
app.get("/health", (c) => c.json({ ok: true }));
app.on("PUT", "/items/:id", (c) => c.json({ id: c.req.param("id") }));
app.on(["PATCH"], "/items/:id", () => undefined);
app.route("/users", users);
export default app;
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, {
        kind: FrameworkKind.Hono,
        modulePath: appPath,
      }),
    );

    expect(source.shouldProcessFile("app.ts")).toBe(true);
    expect(source.shouldProcessFile("users.ts")).toBe(false);
    expect(source.precheckFile(appPath)).toBe(true);
    expect(source.getRoutePath(appPath)).toBe("/app");
    expect(convertCallExpressionPath("users/:id?")).toBe("/users/{id}");

    const routes = source.processFile(appPath);
    expect(routes.map((route) => `${route.method} ${route.routePath}`).toSorted()).toEqual([
      "GET /api/health",
      "GET /api/users/{id}",
      "PATCH /api/items/{id}",
      "PUT /api/items/{id}",
    ]);
  });

  it("discovers Express route chains and use() mounts", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-express-"));
    tempDirs.push(tempDir);
    const projectsPath = path.join(tempDir, "projects.ts");
    const appPath = path.join(tempDir, "index.ts");
    fs.writeFileSync(
      projectsPath,
      `import { Router } from "express";
export const projects = Router();
projects.route("/:projectId").get(() => undefined).post(() => undefined);
`,
    );
    fs.writeFileSync(
      appPath,
      `import express from "express";
import { projects } from "./projects";
const app = express();
app.get("/health", (_req, res) => res.json({ ok: true }));
app.use("/projects", projects);
export default app;
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, {
        kind: FrameworkKind.Express,
        modulePath: appPath,
      }),
    );

    expect(
      source
        .processFile(appPath)
        .map((route) => `${route.method} ${route.routePath}`)
        .toSorted(),
    ).toEqual(["GET /health", "GET /projects/{projectId}", "POST /projects/{projectId}"]);
  });

  it("ignores method calls on receivers that are not routers", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-receiver-"));
    tempDirs.push(tempDir);
    const appPath = path.join(tempDir, "index.ts");
    fs.writeFileSync(
      appPath,
      `import express from "express";
const app = express();
const router = express.Router();
const cache = new Map<string, string>();
const params = new URLSearchParams();
cache.delete("users");
params.get("page");
router.get("/:id", (req, res) => {
  req.get("authorization");
  res.get("content-type");
  res.json({ id: req.params.id });
});
export function register(api: express.Router) {
  api.delete("/sessions/:id", (_req, res) => res.end());
}
function helper(store: { get(key: string): string }) {
  store.get("unrelated");
}
helper({ get: () => "" });
app.use("/users", router);
export default app;
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, { kind: FrameworkKind.Express, modulePath: appPath }),
    );

    expect(
      source
        .processFile(appPath)
        .map((route) => `${route.method} ${route.routePath}`)
        .toSorted(),
    ).toEqual(["DELETE /sessions/{id}", "GET /users/{id}"]);
  });

  it("discovers Express all(), array paths, and same-file router mounts", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-express-more-"));
    tempDirs.push(tempDir);
    const appPath = path.join(tempDir, "index.ts");
    fs.writeFileSync(
      appPath,
      `import express, { Router } from "express";
const app = express();
const v1 = Router();
v1.route("/items/:itemId(\\d+)").get((_req, res) => res.json({})).put((_req, res) => res.json({}));
v1.get(["/a", "/b"], (_req, res) => res.json({}));
app.all("/ping", (_req, res) => res.end());
app.use("/v1", v1);
export default app;
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, { kind: FrameworkKind.Express, modulePath: appPath }),
      {
        methodCallees: ["get", "post", "put", "patch", "delete", "all", "options", "head"],
        useCallee: "use",
      },
    );

    expect(
      source
        .processFile(appPath)
        .map((route) => `${route.method} ${route.routePath}`)
        .toSorted(),
    ).toEqual([
      "DELETE /ping",
      "GET /ping",
      "GET /v1/a",
      "GET /v1/b",
      "GET /v1/items/{itemId}",
      "PATCH /ping",
      "POST /ping",
      "PUT /ping",
      "PUT /v1/items/{itemId}",
    ]);
  });

  it("converts Hono and Express path syntax to OpenAPI templates", () => {
    expect(expandCallExpressionPath("/files/*")).toEqual(["/files/{wildcard}"]);
    expect(expandCallExpressionPath("/files/*splat")).toEqual(["/files/{splat}"]);
    expect(expandCallExpressionPath("/posts/:id{[0-9]+}")).toEqual(["/posts/{id}"]);
    expect(expandCallExpressionPath("/files/:path{.+/.+}")).toEqual(["/files/{path}"]);
    expect(expandCallExpressionPath("/users/:id(\\d+)")).toEqual(["/users/{id}"]);
    expect(expandCallExpressionPath("/a/:org-:repo")).toEqual(["/a/{org}-{repo}"]);
    expect(expandCallExpressionPath("/opt/:id?")).toEqual(["/opt/{id}", "/opt"]);
    expect(expandCallExpressionPath("/users{/:id}/edit")).toEqual([
      "/users/{id}/edit",
      "/users/edit",
    ]);
    expect(convertCallExpressionPath("/opt/:id?/x")).toBe("/opt/{id}/x");
  });

  it("handles class-held routers, typed bindings, and unresolvable mounts", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-edges-more-"));
    tempDirs.push(tempDir);
    const appPath = path.join(tempDir, "index.ts");
    fs.writeFileSync(
      appPath,
      `import { Hono } from "hono";
import { externalApp } from "external-package";
declare function makeSubApp(): Hono;
const app: Hono = (new Hono() as Hono)!;
const typedCache: Map<string, string> = new Map();
typedCache.get("cached");
app.get("env");
class Server {
  app = new Hono();
  register() {
    this.app.get("/from-class", (c) => c.text("ok"));
  }
}
app.route("/sub", makeSubApp());
app.route("/external", externalApp);
const id = "1";
app.get(\`/dynamic/\${id}\`, (c) => c.text("dynamic"));
app.on("TRACE", "/trace", (c) => c.text("trace"));
export { Server };
export default app;
`,
    );
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    try {
      const source = new CallExpressionRouteSource(
        createConfig(tempDir, { kind: FrameworkKind.Hono, modulePath: appPath }),
      );

      expect(
        source
          .processFile(appPath)
          .map((route) => `${route.method} ${route.routePath}`)
          .toSorted(),
      ).toEqual(["GET /from-class"]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('mounted at "/sub"'));
    } finally {
      warn.mockRestore();
    }
  });

  it("follows basePath clones, imported routers, untyped app parameters, and TS wrappers", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-bindings-"));
    tempDirs.push(tempDir);
    const sharedPath = path.join(tempDir, "shared.ts");
    const appPath = path.join(tempDir, "index.ts");
    fs.writeFileSync(
      sharedPath,
      `import { Hono } from "hono";\nexport const shared = new Hono();\n`,
    );
    fs.writeFileSync(
      appPath,
      `import { Hono } from "hono";
import { shared } from "./shared";
const app = new Hono();
const v1 = app.basePath("/v1");
const v2 = v1.basePath("/v2");
v1.get("/ping", (c) => c.text("pong"));
v2.get("/pong", (c) => c.text("ping"));
shared.get("/shared", (c) => c.text("shared"));
function register(app) {
  app.get("/registered", (c) => c.text("ok"));
}
const wrapped = (new Hono().get("/wrapped", (c) => c.text("ok")) as Hono);
app.route("/w", wrapped);
const items = new Map();
const alias = items;
alias.get("not-a-route", () => undefined);
app.on(handler, "/ignored", () => undefined);
register(app);
export default app;
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, { kind: FrameworkKind.Hono, modulePath: appPath }),
    );

    expect(
      source
        .processFile(appPath)
        .map((route) => `${route.method} ${route.routePath}`)
        .toSorted(),
    ).toEqual([
      "GET /registered",
      "GET /shared",
      "GET /v1/ping",
      "GET /v1/v2/pong",
      "GET /w/wrapped",
    ]);
    expect(expandCallExpressionPath("/files/:path+")).toEqual(["/files/{path}"]);
    expect(expandCallExpressionPath("/files/:path*")).toEqual(["/files/{path}", "/files"]);
    expect(expandCallExpressionPath("/broken{group")).toEqual(["/broken{group"]);
    expect(expandCallExpressionPath("/a/*/b/*")).toEqual(["/a/{wildcard}/b/{wildcard2}"]);
  });

  it("reads JSDoc from the enclosing statement when includeOpenApiRoutes is on", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-jsdoc-"));
    tempDirs.push(tempDir);
    const filePath = path.join(tempDir, "app.ts");
    fs.writeFileSync(
      filePath,
      `import { Hono } from "hono";
const app = new Hono();

/**
 * Documented user route.
 * @operationId documentedGetUser
 * @openapi
 */
app.get("/users/:id", () => undefined);

app.get("/hidden", () => undefined);
`,
    );

    const source = new CallExpressionRouteSource(
      createConfig(tempDir, { kind: FrameworkKind.Hono }, { includeOpenApiRoutes: true }),
    );

    const routes = source.processFile(filePath);
    expect(routes.map((route) => `${route.method} ${route.routePath}`).toSorted()).toEqual([
      "GET /hidden",
      "GET /users/{id}",
    ]);
    expect(routes.find((route) => route.routePath === "/users/{id}")?.dataTypes.isOpenApi).toBe(
      true,
    );
    expect(routes.find((route) => route.routePath === "/hidden")?.dataTypes.isOpenApi).toBe(false);
  });

  it("skips unmarked OpenAPI routes and files outside the scan root", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-call-edges-"));
    tempDirs.push(tempDir);
    const apiDir = path.join(tempDir, "src");
    fs.mkdirSync(apiDir);
    const filePath = path.join(apiDir, "app.ts");
    fs.writeFileSync(filePath, `const app = { get() {} };\napp.get("/plain", () => undefined);\n`);

    const source = new CallExpressionRouteSource(
      createConfig(apiDir, { kind: FrameworkKind.Hono }, { includeOpenApiRoutes: true }),
    );

    expect(source.precheckFile(filePath)).toBe(false);
    expect(source.getRoutePath(path.join(tempDir, "outside.ts"))).toBe("/");
    expect(source.shouldProcessFile("notes.md")).toBe(false);
    expect(source.processFile(path.join(tempDir, "missing.ts"))).toEqual([]);
  });
});

function createConfig(
  apiDir: string,
  framework: ResolvedOpenApiConfig["framework"],
  overrides: Partial<ResolvedOpenApiConfig> = {},
): ResolvedOpenApiConfig {
  return {
    apiDir,
    routerType: "app",
    schemaDir: apiDir,
    docsUrl: "api-docs",
    ui: "scalar",
    outputFile: "openapi.json",
    outputDir: "./public",
    includeOpenApiRoutes: false,
    ignoreRoutes: [],
    schemaType: "typescript",
    schemaBackends: ["typescript"],
    schemaFiles: [],
    framework,
    next: {},
    diagnostics: { enabled: true },
    openapiVersion: "3.1",
    debug: false,
    ...overrides,
  };
}
