import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  clearTypeScriptRuntimeCache,
  getBestEffortScriptTarget,
  getTypeScriptVersionSupport,
  isTypeScriptUnavailableError,
  resolveTypeScriptRuntime,
  TypeScriptUnavailableError,
} from "@workspace/openapi-core/shared/typescript-runtime.js";

describe("TypeScript runtime adapter", () => {
  const roots: string[] = [];

  afterEach(() => {
    clearTypeScriptRuntimeCache();
    roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
  });

  it("prefers the TypeScript package installed in the target project", () => {
    const root = createTempRoot("nxog-ts-runtime-local-");
    writeMockTypeScriptPackage(root, "6.0.2", 600);
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);

    expect(runtime.version).toBe("6.0.2");
    expect(fs.realpathSync(runtime.packagePath)).toBe(
      fs.realpathSync(path.join(root, "node_modules", "typescript")),
    );
    expect(runtime.ts).toBeDefined();
    if (!runtime.ts) {
      throw new Error("Expected classic TypeScript runtime to be loaded");
    }
    expect(getBestEffortScriptTarget(runtime.ts)).toBe(600);
  });

  it("falls back to the workspace TypeScript package when a project has none", () => {
    const root = createTempRoot("nxog-ts-runtime-fallback-");
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);

    expect(runtime.version).toBe("6.0.2");
    expect(runtime.packagePath).not.toContain(root);
    expect(runtime.support).toBe("supported");
  });

  it("keeps runtimes cached separately by resolved package path", () => {
    const firstRoot = createTempRoot("nxog-ts-runtime-first-");
    const secondRoot = createTempRoot("nxog-ts-runtime-second-");
    writeMockTypeScriptPackage(firstRoot, "6.0.2", 600);
    writeMockTypeScriptNativePackage(secondRoot, "7.0.0");

    const firstRuntime = resolveTypeScriptRuntime(path.join(firstRoot, "src", "route.ts"));
    const secondRuntime = resolveTypeScriptRuntime(path.join(secondRoot, "src", "route.ts"));
    const cachedFirstRuntime = resolveTypeScriptRuntime(path.join(firstRoot, "src", "other.ts"));

    expect(firstRuntime.version).toBe("6.0.2");
    expect(secondRuntime.version).toBe("7.0.0");
    expect(firstRuntime.packagePath).not.toBe(secondRuntime.packagePath);
    expect(cachedFirstRuntime).toBe(firstRuntime);
  });

  it("reports supported TypeScript versions from 5.9 through 7.x", () => {
    expect(getTypeScriptVersionSupport("5.8.3")).toBe("too-old");
    expect(getTypeScriptVersionSupport("5.9.3")).toBe("supported");
    expect(getTypeScriptVersionSupport("6.0.2")).toBe("supported");
    expect(getTypeScriptVersionSupport("7.0.0-dev.20260626")).toBe("supported");
    expect(getTypeScriptVersionSupport("8.0.0")).toBe("too-new");
    expect(getTypeScriptVersionSupport("not-a-version")).toBe("too-new");
    expect(getBestEffortScriptTarget({ ScriptTarget: { LatestStandard: 99, ES2022: 9 } })).toBe(99);
    expect(
      new TypeScriptUnavailableError({
        packagePath: "/virtual/typescript",
        support: "too-new",
        version: "8.0.0",
      }).message,
    ).toContain("not supported");
    expect(
      new TypeScriptUnavailableError({
        packagePath: "/virtual/typescript",
        support: "supported",
        version: "7.0.0",
        fallbackReason: "native API missing",
      }).message,
    ).toContain("native API missing");
    expect(
      isTypeScriptUnavailableError(
        new TypeScriptUnavailableError({
          packagePath: "/virtual/typescript",
          support: "too-old",
          version: "5.8.3",
        }),
      ),
    ).toBe(true);
    expect(isTypeScriptUnavailableError(new Error("nope"))).toBe(false);
  });

  it("marks unsupported project TypeScript packages without loading the compiler", () => {
    const root = createTempRoot("nxog-ts-runtime-old-");
    writeMockTypeScriptPackage(root, "5.8.3", 99);
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);
    expect(runtime.support).toBe("too-old");
    expect(runtime.version).toBe("5.8.3");
    expect(runtime.ts).toBeUndefined();
    expect(runtime.native).toBeUndefined();
  });

  it("reads TypeScript 7 package metadata without loading a bare package export", () => {
    const root = createTempRoot("nxog-ts-runtime-native-");
    writeMockTypeScriptNativePackage(root, "7.0.1-rc");
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);

    expect(runtime.version).toBe("7.0.1-rc");
    expect(runtime.support).toBe("supported");
    expect(runtime.native?.surface).toBe("unstable");
    expect(runtime.ts).toBeUndefined();
    expect(fs.realpathSync(runtime.packagePath)).toBe(
      fs.realpathSync(path.join(root, "node_modules", "typescript")),
    );
  });

  it("loads the stable TypeScript 7.1 native API subpaths before the 7.0 unstable ones", () => {
    const root = createTempRoot("nxog-ts-runtime-native-stable-");
    writeMockTypeScriptNativePackage(root, "7.1.2", "stable");
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);

    expect(runtime.version).toBe("7.1.2");
    expect(runtime.native?.surface).toBe("stable");
    expect(runtime.native?.sync).toHaveProperty("API");
    expect(runtime.native?.ast).toHaveProperty("SyntaxKind");
    expect(runtime.fallbackReason).toBeUndefined();
  });

  it("falls back to the bundled TypeScript 6 API when a TypeScript 7 package has no native exports", () => {
    const root = createTempRoot("nxog-ts-runtime-native-missing-");
    writeMockTypeScriptPackageWithoutApi(root, "7.0.2");
    const sourceFile = path.join(root, "src", "route.ts");

    const runtime = resolveTypeScriptRuntime(sourceFile);

    expect(runtime.version).toBe("6.0.2");
    expect(runtime.requestedVersion).toBe("7.0.2");
    expect(fs.realpathSync(runtime.requestedPackagePath ?? "")).toBe(
      fs.realpathSync(path.join(root, "node_modules", "typescript")),
    );
    expect(runtime.fallbackReason).toContain("does not expose the native compiler API");
    expect(runtime.fallbackReason).toContain("./sync");
    expect(runtime.fallbackReason).toContain("./unstable/sync");
    expect(runtime.ts).toBeDefined();
    expect(runtime.native).toBeUndefined();
  });

  function createTempRoot(prefix: string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    roots.push(root);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    return root;
  }
});

function writeMockTypeScriptPackage(root: string, version: string, latestTarget: number) {
  const packageRoot = path.join(root, "node_modules", "typescript");
  fs.mkdirSync(path.join(packageRoot, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    JSON.stringify({ name: "typescript", version, main: "./lib/typescript.js" }),
  );
  fs.writeFileSync(
    path.join(packageRoot, "lib", "typescript.js"),
    `module.exports = { version: ${JSON.stringify(version)}, ScriptTarget: { ES2022: 2022, Latest: ${latestTarget} } };\n`,
  );
}

function writeMockTypeScriptNativePackage(
  root: string,
  version: string,
  surface: "stable" | "unstable" = "unstable",
) {
  const prefix = surface === "stable" ? "." : "./unstable";
  const packageRoot = path.join(root, "node_modules", "typescript");
  fs.mkdirSync(path.join(packageRoot, "dist", "api", "sync"), { recursive: true });
  fs.mkdirSync(path.join(packageRoot, "dist", "ast"), { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "typescript",
      version,
      type: "module",
      exports: {
        "./package.json": "./package.json",
        [`${prefix}/sync`]: "./dist/api/sync/api.js",
        [`${prefix}/ast`]: "./dist/ast/index.js",
      },
    }),
  );
  fs.writeFileSync(
    path.join(packageRoot, "dist", "api", "sync", "api.js"),
    "export class API {}; export const SymbolFlags = {}; export const TypeFlags = {}; export const ModifierFlags = {}; export const ObjectFlags = {};\n",
  );
  fs.writeFileSync(
    path.join(packageRoot, "dist", "ast", "index.js"),
    "export const SyntaxKind = {};\n",
  );
}

function writeMockTypeScriptPackageWithoutApi(root: string, version: string) {
  const packageRoot = path.join(root, "node_modules", "typescript");
  fs.mkdirSync(packageRoot, { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "typescript",
      version,
      type: "module",
      exports: {
        "./package.json": "./package.json",
      },
    }),
  );
}
