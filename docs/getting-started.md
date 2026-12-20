# Getting Started And Configuration

This guide expands on the quick start in the root [README](../README.md) and
covers the day-to-day setup flow for `next-openapi-gen` across the currently
supported frameworks.

## Requirements

- Node.js `>=24`
- TypeScript `>=5.9 <8` when using TypeScript schemas or checker-assisted response inference. `next-openapi-gen` resolves the TypeScript compiler from your project first, uses TypeScript 7's native checker API when available, and uses its bundled TypeScript 6 compatibility compiler as a fallback.
- One of the supported frameworks:
  - Next.js with App Router or Pages Router
  - TanStack Router
  - React Router
  - Remix
  - SvelteKit
  - Nuxt
  - Astro
  - Hono
  - Express
- Route handlers documented with JSDoc tags when you want explicit metadata

TypeScript 7 can be installed as your project `tsc` for faster builds and
editor feedback. The generator uses the native checker API from TypeScript 7.1's
stable `typescript/sync` and `typescript/ast` exports, or from
`typescript/unstable/*` on TypeScript 7.0, keeps TypeScript 5.9 through 7 in its
support window, and falls back to the TypeScript 6 API package for checker
features when a native TypeScript 7 API is unavailable. If no checker can be
loaded at all, generation reports a `typescript-checker-unavailable` error
diagnostic, so `diagnostics.failOn: "error"` or `--fail-on error` stops the run
instead of writing an incomplete document.

## Install

Choose your package manager:

```bash
pnpm add -D next-openapi-gen
```

```bash
npm install --save-dev next-openapi-gen
```

```bash
yarn add --dev next-openapi-gen
```

## Pick your framework

`init` can scaffold framework-aware defaults for all supported stacks.

| Framework       | `init` flag                | Default `apiDir`   | Default docs page output                              | Default `includeOpenApiRoutes` |
| --------------- | -------------------------- | ------------------ | ----------------------------------------------------- | ------------------------------ |
| Next.js         | `--framework next`         | `./src/app/api`    | `src/app/<docsUrl>/page.tsx` when `src/` exists       | `false`                        |
| TanStack Router | `--framework tanstack`     | `./src/routes/api` | `src/routes/<docsUrl>.tsx`                            | `true`                         |
| React Router    | `--framework react-router` | `./src/routes/api` | `src/routes/<docsUrl>.tsx` or `src/routes/_index.tsx` | `true`                         |
| Remix           | `--framework remix`        | `./app/routes`     | `app/routes/<docsUrl>.tsx`                            | `true`                         |
| SvelteKit       | `--framework sveltekit`    | `./src/routes`     | `src/routes/<docsUrl>/+page.svelte`                   | `true`                         |
| Nuxt            | `--framework nuxt`         | `./server/api`     | `pages/<docsUrl>.vue`                                 | `true`                         |
| Astro           | `--framework astro`        | `./src/pages/api`  | `src/pages/<docsUrl>.astro`                           | `true`                         |
| Hono            | `--framework hono`         | `./src`            | `src/api-docs.ts` mountable app                       | `true`                         |
| Express         | `--framework express`      | `./src`            | `src/api-docs.ts` mountable router                    | `true`                         |

Next.js is the default, so `pnpm exec openapi-gen init` and
`pnpm exec openapi-gen init --framework next` are equivalent.

### How file routes become OpenAPI paths

File-routed frameworks follow their own naming rules:

| Framework                     | Route file                                                  | OpenAPI path(s)                              |
| ----------------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| SvelteKit                     | `[[lang]]/items/+server.ts`                                 | `/{lang}/items` and `/items`                 |
| SvelteKit                     | `items/[id=integer]/+server.ts`                             | `/items/{id}`                                |
| SvelteKit, Astro              | `files/[...path]`                                           | `/files/{path}` and `/files`                 |
| SvelteKit, Nuxt, Astro        | `sitemap.xml/+server.ts`, `feed.xml.get.ts`, `data.json.ts` | `/sitemap.xml`, `/feed.xml`, `/data.json`    |
| Nuxt                          | `files/[...path].get.ts`, `proxy/[...].ts`                  | `/files/{path}`, `/proxy/{_}`                |
| Remix, React Router           | `files.$.ts`                                                | `/files/{splat}`                             |
| TanStack Router               | `files/$.ts`                                                | `/files/{_splat}`                            |
| Remix, React Router           | `($lang).about.ts`                                          | `/{lang}/about` and `/about`                 |
| TanStack Router               | `{-$lang}/about.ts`                                         | `/{lang}/about` and `/about`                 |
| Remix, React Router, TanStack | `_auth.login.ts`, `users_.$id.edit.ts`, `sitemap[.]xml.ts`  | `/login`, `/users/{id}/edit`, `/sitemap.xml` |

Route groups such as `(admin)` are dropped (except in Remix and React Router, where parentheses
mark optional segments). OpenAPI path parameters are always required, so a route with optional
segments is documented once per variant: the full path first, then each path without one or more
optional segments. An explicit `@operationId` on such a route gets a `Without<Segment>` suffix on
the shorter paths, for example `listItems` and `listItemsWithoutLang`.

## First run

Initialize the project:

```bash
# Next.js (default)
pnpm exec openapi-gen init

# TanStack Router
pnpm exec openapi-gen init --framework tanstack

# React Router
pnpm exec openapi-gen init --framework react-router

# Remix, SvelteKit, Nuxt, Astro, Hono, or Express
pnpm exec openapi-gen init --framework remix
```

This creates:

- a config file in the project root
- an API docs page at `/api-docs` by default unless you pass `--ui none`
- a UI integration, with `Scalar` as the default

Then generate the spec:

```bash
pnpm exec openapi-gen generate
```

By default this writes `public/openapi.json`.

## Recommended workflow

Use `init` once, then rerun `generate` whenever your routes or schemas change.

A typical setup is:

1. Add or update route JSDoc metadata.
2. Update your Zod schemas, TypeScript types, or reusable OpenAPI fragments.
3. Run `pnpm exec openapi-gen generate`.
4. Review the generated spec or open `/api-docs`.

Set `docs.enabled: true` if generate (including CI) should rewrite the docs
page the same way `init` scaffolds it. This works for every supported
framework. Treat that page as generated scaffolding; keep custom UI work
outside it or disable docs emission after the first write.

For local development, `--watch` is usually the best default:

```bash
pnpm exec openapi-gen generate --watch
```

If you want reusable scripts:

```json
{
  "scripts": {
    "openapi:generate": "openapi-gen generate",
    "openapi:watch": "openapi-gen generate --watch"
  }
}
```

## Configuration file names

`init` writes `openapi-gen.config.ts` by default. Config discovery also accepts:

- `openapi-gen.config.ts` / `.mts` / `.js` / `.mjs`
- `openapi-gen.config.json`
- legacy `next-openapi.config.*`
- legacy `next.openapi.json`

Prefer the modern `openapi-gen.config.*` names. Pass `--output next.openapi.json`
(or any `.json` path) when you want a JSON config. Legacy names still load, but
they emit deprecation warnings.

`init` writes a `defineConfig` module. A minimal typed config looks like:

```ts
import { defineConfig } from "next-openapi-gen";

export default defineConfig({
  openapi: "3.0.0",
  apiDir: "./src/app/api",
  schemaDir: "./src",
  schemaType: "typescript",
});
```

## Choosing an OpenAPI version

- Use `3.0.0` when you want the most conservative output for downstream tools.
- Use `3.1.0` when you want JSON Schema 2020-12-aligned features such as `jsonSchemaDialect`.
- Use `3.2.0` when you want richer route metadata such as `querystring`, enhanced tags, sequential media, and richer example objects.

The checked-in examples follow that split on purpose: most apps stay on `3.0`,
[`../apps/next-app-next-config`](../apps/next-app-next-config) demonstrates a
typed `3.1` config, and [`../apps/next-app-zod`](../apps/next-app-zod)
showcases `3.2` route and document features.

## Configuration shape

`init` creates a config file like this:

```ts
import { defineConfig } from "next-openapi-gen";

export default defineConfig({
  openapi: "3.0.0",
  info: {
    title: "Next.js API",
    version: "1.0.0",
    description: "API generated by next-openapi-gen",
  },
  apiDir: "./src/app/api",
  routerType: "app",
  schemaDir: "./src",
  schemaType: "zod",
  schemaFiles: [],
  outputFile: "openapi.json",
  outputDir: "./public",
  docsUrl: "api-docs",
  includeOpenApiRoutes: false,
  ignoreRoutes: [],
  debug: false,
});
```

Framework-specific defaults mainly change `apiDir`, `framework.kind`, and
`includeOpenApiRoutes`.

For every accepted field, nested option, default, and lifecycle behavior, see
the [complete configuration reference](./configuration-reference.md).

## Important options

| Option                                | Purpose                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `openapi`                             | Target OpenAPI version: `"3.0.0"`, `"3.1.0"`, `"3.2.0"`, or `"3.3-preview"` |
| `apiDir`                              | Route directory to scan                                                     |
| `routerType`                          | `"app"` for App Router or `"pages"` for Pages Router                        |
| `schemaDir`                           | One directory or an array of directories to search for types and schemas    |
| `schemaType`                          | `"zod"`, `"typescript"`, or both                                            |
| `schemaFiles`                         | YAML or JSON OpenAPI fragments merged into the final document               |
| `outputDir` / `outputFile`            | Where the generated spec is written                                         |
| `docsUrl`                             | Route path for the generated docs UI                                        |
| `includeOpenApiRoutes`                | When `true`, only handlers tagged with `@openapi` are included              |
| `ignoreRoutes`                        | Wildcard patterns for routes you never want in the output                   |
| `defaultResponseSet` / `responseSets` | Shared error-response bundles                                               |
| `errorConfig`                         | Templates for consistent generated error schemas                            |
| `authPresets`                         | Customize the `@auth` keyword-to-security-scheme mapping                    |
| `diagnostics`                         | Diagnostic output and CI failure threshold                                  |
| `cache` / `generatedDir`              | Base-document cache and development metadata workspace                      |
| `docs`                                | Emit docs-page scaffolding during generation                                |
| `clientSdk`                           | Run one or more client generators after writing the spec                    |
| `hooks`                               | Observe or customize generation lifecycle stages                            |
| `watch`                               | Watch-mode debounce configuration                                           |
| `debug`                               | Extra generation logs for diagnosing route or schema discovery              |
| `arazzo`                              | Optional Arazzo workflow generation; see [Arazzo](./arazzo.md)              |
| `overlay`                             | Optional Overlay apply/generate; see [Overlay](./overlay.md)                |

The configuration reference includes practical
[client SDK generation](./configuration-reference.md#client-sdk-generation),
[generation hooks](./configuration-reference.md#generation-hooks), and
[cache side-effect behavior](./configuration-reference.md#cache-hits-and-artifact-side-effects).
[`../apps/next-app-ts-config`](../apps/next-app-ts-config) is the checked-in
`clientSdk` golden path.

## Choosing a schema strategy

### Zod-first

Use this when your API contracts already live in exported Zod schemas:

```ts
schemaType: "zod",
schemaDir: "./src/schemas",
```

### TypeScript-first

Use this when your project primarily documents route contracts with exported
TypeScript types:

```ts
schemaType: "typescript",
schemaDir: "./src/types",
```

### Mixed schemas for migrations

Use this when you are gradually moving from TypeScript to Zod or combining code
schemas with external fragments:

```ts
schemaType: ["zod", "typescript"],
schemaDir: "./src/schemas",
schemaFiles: ["./schemas/external-api.yaml"],
```

Resolution priority is:

1. `schemaFiles`
2. `zod`
3. `typescript`

When `schemaType` does not include `"typescript"`, the TypeScript checker
fallback is skipped for unresolved types, so a referenced TS-only type stays
unresolved rather than being inferred through the compiler. Include both
`"zod"` and `"typescript"` if you want that fallback to run during a Zod
migration.

See [workflows and integrations](./workflows-and-integrations.md) for more
mixed-schema examples.

## Choose the right integration

All frameworks can use the CLI directly. Add a framework-specific integration
when you want generation tied to the dev server or build pipeline.

| Integration                     | Use when                                                            | Notes                                                               |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| CLI only                        | You want explicit `generate` or `generate --watch` scripts          | Works across all frameworks and keeps behavior easy to reason about |
| `next-openapi-gen/next`         | You want a Next-specific adapter surface                            | `createNextOpenApiAdapter()` generates on build completion          |
| `next-openapi-gen/vite`         | You are using TanStack Router on Vite, or want the shared Vite path | Generates on build start and watches in dev unless `watch: false`   |
| `next-openapi-gen/react-router` | You want a React Router-specific plugin entrypoint                  | Mirrors the React Router framework adapters explicitly              |
| `next-openapi-gen/remix`        | You want Remix Vite generation                                      | Reuses the shared Vite plugin with Remix adapters                   |
| `next-openapi-gen/sveltekit`    | You want SvelteKit Vite generation                                  | Reuses the shared Vite plugin with SvelteKit adapters               |
| `next-openapi-gen/nuxt`         | You want Nuxt/Nitro build-hook generation                           | Runs generate before the Nitro build                                |
| `next-openapi-gen/astro`        | You want Astro/Vite generation                                      | Injects the Vite plugin from `astro:config:setup`                   |
| `next-openapi-gen/hono`         | You want Hono Vite generation                                       | Reuses the shared Vite plugin with Hono adapters                    |
| `next-openapi-gen/express`      | You want a programmatic Express generate helper                     | No fake Next-style adapter; CLI remains the default path            |

### Next.js

Use the CLI directly for the simplest setup, or wire in the adapter entrypoint
when you want generation attached to the Next build lifecycle.

`createNextOpenApiAdapter()` is the behavior-bearing integration:

```js
import { createNextOpenApiAdapter } from "next-openapi-gen/next";

export default createNextOpenApiAdapter();
```

`withNextOpenApi()` wires the Next build to an internal `next-openapi-gen`
adapter automatically. Use it when you want to stay in `next.config.*` without
checking in a separate adapter module.

### TanStack Router

The public Vite entrypoint is the normal integration path:

```ts
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { createViteOpenApiPlugin } from "next-openapi-gen/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackStart(), createViteOpenApiPlugin(), react()],
});
```

### React Router

React Router projects can use the React Router-specific subpath export or the
shared Vite integration when the app already runs on Vite.

### Remix and SvelteKit

Both stacks reuse the Vite plugin. Import `createRemixOpenApiPlugin` from
`next-openapi-gen/remix` or `createSvelteKitOpenApiPlugin` from
`next-openapi-gen/sveltekit`.

### Nuxt

Add the Nuxt module from `next-openapi-gen/nuxt`. It generates before the Nitro
build. Scan `server/api` files; method comes from the Nitro filename suffix
(`users.get.ts`). If there is no suffix, add `@method` or the generator emits
GET plus a diagnostic.

### Astro

Use the Astro integration from `next-openapi-gen/astro`. Endpoints live under
`src/pages/api` with named `GET`/`POST` exports.

### Hono and Express

Hono can use `next-openapi-gen/hono` on Vite. Express uses the CLI or
`generateExpressOpenApi()` from `next-openapi-gen/express`. Both scan
`app.get` / `router.route` call expressions. Point `framework.modulePath` at
the app entry when you do not want every file under `apiDir` scanned.

## Pages Router setup

`next-openapi-gen` supports the legacy Pages Router.

To use it:

1. Set `routerType` to `"pages"`.
2. Point `apiDir` at your Pages Router API directory, usually `pages/api`.
3. Add `@method` to handlers so the generator can map exported functions to
   HTTP methods.

See [../apps/next-pages-router](../apps/next-pages-router) for a runnable
example.

## Response sets and shared errors

If your API repeats the same error responses on most routes, define response
sets once in your config:

```json
{
  "defaultResponseSet": "common",
  "responseSets": {
    "common": ["400", "401", "500"],
    "public": ["400", "500"],
    "auth": ["400", "401", "403", "500"]
  }
}
```

You can then override the default set per route with `@responseSet` or add
individual extra responses with `@add`.

Error responses are generated as `application/json` by default. To describe
errors as [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details,
set `contentType` on `errorConfig`. A code can override it with its own
`contentType`:

```ts
errorConfig: {
  contentType: "application/problem+json",
  template: {
    type: "object",
    properties: {
      type: { type: "string", format: "uri-reference" },
      title: { type: "string", example: "{{TITLE}}" },
      status: { type: "integer" },
    },
  },
  codes: {
    "404": { description: "Not found", variables: { TITLE: "Not Found" } },
    "500": { description: "Server error", contentType: "application/json" },
  },
}
```

Entries in `errorDefinitions` accept the same `contentType` field.

## Ignoring routes

There are two common ways to keep internal or incomplete endpoints out of the
spec:

- add `@ignore` to a specific handler
- add wildcard patterns to `ignoreRoutes`

Example:

```json
{
  "ignoreRoutes": ["/internal/*", "/debug", "/admin/test/*"]
}
```

## Production notes

- By default the spec is written to `public/openapi.json`, which makes it easy
  to serve and inspect. If you do not want that file publicly accessible, point
  `outputDir` somewhere else and wire the UI or deployment flow accordingly.
- The generated docs page is a normal application route. Treat it like any
  other public route if your API docs should be private.
- If you only want the OpenAPI file and not the UI page, run `init` with
  `--ui none`.

## Where to go next

- [Complete configuration reference](./configuration-reference.md)
- [JSDoc reference](./jsdoc-reference.md)
- [Workflows and integrations](./workflows-and-integrations.md)
- [FAQ and troubleshooting](./faq.md)
- [OpenAPI version coverage](./openapi-version-coverage.md)
