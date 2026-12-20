import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { GenericRouteSource } from "@workspace/openapi-core/frameworks/shared/generic-route-source.js";
import { FrameworkKind, type ResolvedOpenApiConfig } from "@workspace/openapi-core/shared/types.js";
import { createAstroFrameworkSource } from "@workspace/openapi-framework-astro/frameworks/astro/source.js";
import { createNuxtFrameworkSource } from "@workspace/openapi-framework-nuxt/frameworks/nuxt/source.js";
import { createReactRouterFrameworkSource } from "@workspace/openapi-framework-react-router/frameworks/react-router/source.js";
import { createRemixFrameworkSource } from "@workspace/openapi-framework-remix/frameworks/remix/source.js";
import { createSvelteKitFrameworkSource } from "@workspace/openapi-framework-sveltekit/frameworks/sveltekit/source.js";
import { createTanStackFrameworkSource } from "@workspace/openapi-framework-tanstack/frameworks/tanstack/source.js";

const API_DIR = path.join(os.tmpdir(), "nxog-file-route-paths", "routes");

function createConfig(kind: FrameworkKind, apiDir = API_DIR): ResolvedOpenApiConfig {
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
    framework: { kind },
    next: {},
    diagnostics: { enabled: true },
    openapiVersion: "3.1",
    debug: false,
  };
}

const sources: Record<string, (apiDir?: string) => GenericRouteSource> = {
  sveltekit: (apiDir) =>
    createSvelteKitFrameworkSource(createConfig(FrameworkKind.SvelteKit, apiDir)),
  nuxt: (apiDir) => createNuxtFrameworkSource(createConfig(FrameworkKind.Nuxt, apiDir)),
  astro: (apiDir) => createAstroFrameworkSource(createConfig(FrameworkKind.Astro, apiDir)),
  remix: (apiDir) => createRemixFrameworkSource(createConfig(FrameworkKind.Remix, apiDir)),
  "react-router": (apiDir) =>
    createReactRouterFrameworkSource(createConfig(FrameworkKind.ReactRouter, apiDir)),
  tanstack: (apiDir) => createTanStackFrameworkSource(createConfig(FrameworkKind.TanStack, apiDir)),
};

// [framework, file relative to apiDir, expected paths (full path first)]
const cases: Array<[string, string, string[]]> = [
  // SvelteKit: https://svelte.dev/docs/kit/advanced-routing
  ["sveltekit", "[[lang]]/items/+server.ts", ["/{lang}/items", "/items"]],
  ["sveltekit", "[[lang=locale]]/+server.ts", ["/{lang}", "/"]],
  ["sveltekit", "items/[id=integer]/+server.ts", ["/items/{id}"]],
  ["sveltekit", "files/[...path]/+server.ts", ["/files/{path}", "/files"]],
  ["sveltekit", "files/[...path=segments]/meta/+server.ts", ["/files/{path}/meta", "/files/meta"]],
  ["sveltekit", "reports/[from]-[to]/+server.ts", ["/reports/{from}-{to}"]],
  ["sveltekit", "(app)/health/+server.ts", ["/health"]],
  ["sveltekit", "sitemap.xml/+server.ts", ["/sitemap.xml"]],
  ["sveltekit", "[x+2e]well-known/+server.ts", ["/.well-known"]],
  ["sveltekit", "emoji/[u+1f600]/+server.ts", ["/emoji/\u{1f600}"]],
  // Nuxt / Nitro: https://nitro.build/guide/routing
  ["nuxt", "[[slug]].get.ts", ["/{slug}", "/"]],
  ["nuxt", "files/[...path].get.ts", ["/files/{path}"]],
  ["nuxt", "proxy/[...].ts", ["/proxy/{_}"]],
  ["nuxt", "(admin)/stats.get.ts", ["/stats"]],
  ["nuxt", "feed.xml.get.ts", ["/feed.xml"]],
  ["nuxt", "users/[id]/index.get.ts", ["/users/{id}"]],
  // Astro: https://docs.astro.build/en/guides/routing/
  ["astro", "data.json.ts", ["/data.json"]],
  ["astro", "docs/[...slug].ts", ["/docs/{slug}", "/docs"]],
  ["astro", "[lang]-[version]/info.ts", ["/{lang}-{version}/info"]],
  ["astro", "index.ts", ["/"]],
  // Remix v2 flat routes: https://remix.run/docs/en/main/file-conventions/routes
  ["remix", "files.$.tsx", ["/files/{splat}"]],
  ["remix", "sitemap[.]xml.tsx", ["/sitemap.xml"]],
  ["remix", "_auth.login.tsx", ["/login"]],
  ["remix", "users_.$id.edit.tsx", ["/users/{id}/edit"]],
  ["remix", "($lang).about.tsx", ["/{lang}/about", "/about"]],
  ["remix", "($lang).(en).docs.tsx", ["/{lang}/en/docs", "/{lang}/docs", "/en/docs", "/docs"]],
  ["remix", "api._index.tsx", ["/api"]],
  ["remix", "api.users.$id/route.tsx", ["/api/users/{id}"]],
  ["remix", "[_]private.tsx", ["/_private"]],
  ["remix", "api.v1[.]0.users.ts", ["/api/v1.0/users"]],
  // React Router v7 file routes (@react-router/fs-routes) share the Remix v2 conventions.
  ["react-router", "files.$.ts", ["/files/{splat}"]],
  ["react-router", "_layout.settings.ts", ["/settings"]],
  [
    "react-router",
    "($lang).projects.$projectId.ts",
    ["/{lang}/projects/{projectId}", "/projects/{projectId}"],
  ],
  // TanStack Router: https://tanstack.com/router/latest/docs/framework/react/routing/file-naming-conventions
  ["tanstack", "files/$.ts", ["/files/{_splat}"]],
  ["tanstack", "files.$.ts", ["/files/{_splat}"]],
  ["tanstack", "_layout/posts.ts", ["/posts"]],
  ["tanstack", "posts_.$postId.edit.ts", ["/posts/{postId}/edit"]],
  ["tanstack", "script[.]js.ts", ["/script.js"]],
  ["tanstack", "{-$lang}/about.ts", ["/{lang}/about", "/about"]],
  ["tanstack", "(admin)/stats.ts", ["/stats"]],
  ["tanstack", "posts.index.ts", ["/posts"]],
  ["tanstack", "files/prefix{$name}.ts", ["/files/prefix{name}"]],
];

describe("file-route path conventions", () => {
  it.each(cases)("%s maps %s", (framework, relativeFile, expected) => {
    const source = sources[framework]();
    const filePath = path.join(API_DIR, relativeFile);

    expect(source.getRoutePath(filePath)).toBe(expected[0]);
    expect(source.getRoutePaths(filePath)).toEqual(expected);
  });
});

describe("optional file-route segments", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    tempDirs.splice(0).forEach((tempDir) => fs.rmSync(tempDir, { recursive: true, force: true }));
  });

  it("emits one route per optional-segment variant and keeps explicit ids unique", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-optional-segments-"));
    tempDirs.push(tempDir);
    const filePath = path.join(tempDir, "[[lang]]", "items", "+server.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      `/**
 * List items.
 * @operationId listItems
 */
export async function GET() {}
`,
    );

    const routes = sources.sveltekit(tempDir).processFile(filePath);

    expect(routes.map((route) => [route.method, route.routePath])).toEqual([
      ["GET", "/{lang}/items"],
      ["GET", "/items"],
    ]);
    expect(routes.map((route) => route.dataTypes.operationId)).toEqual([
      "listItems",
      "listItemsWithoutLang",
    ]);
  });

  it("uses a given route path as-is and leaves generated operation ids alone", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-optional-segments-"));
    tempDirs.push(tempDir);
    const filePath = path.join(tempDir, "[[lang]]", "+server.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "export async function GET() {}\n");

    const source = sources.sveltekit(tempDir);

    expect(source.processFile(filePath, "/custom").map((route) => route.routePath)).toEqual([
      "/custom",
    ]);
    expect(
      source.processFile(filePath).map((route) => [route.routePath, route.dataTypes.operationId]),
    ).toEqual([
      ["/{lang}", ""],
      ["/", ""],
    ]);
  });
});
