import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const packageSrcDirs = {
  "@workspace/openapi-arazzo": path.join(rootDir, "packages", "openapi-arazzo", "src"),
  "@workspace/openapi-cli": path.join(rootDir, "packages", "openapi-cli", "src"),
  "@workspace/openapi-core": path.join(rootDir, "packages", "openapi-core", "src"),
  "@workspace/openapi-framework-next": path.join(
    rootDir,
    "packages",
    "openapi-framework-next",
    "src",
  ),
  "@workspace/openapi-framework-react-router": path.join(
    rootDir,
    "packages",
    "openapi-framework-react-router",
    "src",
  ),
  "@workspace/openapi-framework-tanstack": path.join(
    rootDir,
    "packages",
    "openapi-framework-tanstack",
    "src",
  ),
  "@workspace/openapi-framework-remix": path.join(
    rootDir,
    "packages",
    "openapi-framework-remix",
    "src",
  ),
  "@workspace/openapi-framework-sveltekit": path.join(
    rootDir,
    "packages",
    "openapi-framework-sveltekit",
    "src",
  ),
  "@workspace/openapi-framework-nuxt": path.join(
    rootDir,
    "packages",
    "openapi-framework-nuxt",
    "src",
  ),
  "@workspace/openapi-framework-astro": path.join(
    rootDir,
    "packages",
    "openapi-framework-astro",
    "src",
  ),
  "@workspace/openapi-framework-hono": path.join(
    rootDir,
    "packages",
    "openapi-framework-hono",
    "src",
  ),
  "@workspace/openapi-framework-express": path.join(
    rootDir,
    "packages",
    "openapi-framework-express",
    "src",
  ),
  "@workspace/openapi-init": path.join(rootDir, "packages", "openapi-init", "src"),
  "@workspace/openapi-overlay": path.join(rootDir, "packages", "openapi-overlay", "src"),
  "@next-openapi-gen": path.join(rootDir, "packages", "next-openapi-gen", "src"),
  "next-openapi-gen": path.join(rootDir, "packages", "next-openapi-gen", "src"),
} as const;

export default defineConfig({
  resolve: {
    alias: packageSrcDirs,
  },
  test: {
    globals: true,
    environment: "node",
    include: ["tests/bench/**/*.test.ts"],
    exclude: ["**/.pnpm-store/**", "**/node_modules/**", ".pnpm-store/**"],
    benchmark: {
      include: ["**/*.bench.ts"],
      exclude: ["**/.pnpm-store/**", "**/node_modules/**", ".pnpm-store/**"],
    },
    reporters: ["default", "./tests/bench/helpers/bench-json-reporter.ts"],
  },
});
