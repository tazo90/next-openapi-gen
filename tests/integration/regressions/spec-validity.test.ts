import fs from "node:fs";
import path from "node:path";

import { describe, it } from "vitest";

import { expectValidOpenApiDocument } from "../../helpers/spec-validation.js";
import {
  generateFixtureSpec,
  generateProjectSpec,
  getProjectFixturePath,
  type FixtureOpenApiVersion,
} from "../../helpers/test-project.js";

/**
 * Every generated document must match the official OpenAPI schema for its version and have
 * no dangling internal `$ref`s. This sweeps every integration fixture (each checked-in
 * `templates/openapi-<version>.json`) and every committed `apps/<app>/public/openapi.json`.
 *
 * Known-invalid output is recorded in KNOWN_INVALID as an expected failure (`it.fails`) naming
 * the bug, so it stays visible: when a fix lands, the case starts passing, `it.fails` reports
 * it, and the entry must be removed in the fix PR.
 */

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const fixturesRoot = getProjectFixturePath();

const RESPONSES_EMPTY =
  "operations with no annotated or inferred response emit `responses: {}` (summary 2.1)";
const REQUIRED_EMPTY_30 =
  "drizzle-zod `createInsertSchema` with every field refined to `.optional()` emits `required: []`, which OpenAPI 3.0 forbids (minItems 1)";
const GENERIC_COMPONENT_NAME =
  "generic TS types become component keys like `PaginatedResponse<Order>` instead of a sanitized name (internals #9)";

const KNOWN_INVALID: Record<string, string> = {
  "fixture:next/app-router/drizzle-zod-flow@3.0": REQUIRED_EMPTY_30,
  "fixture:next/app-router/drizzle-zod-flow-at-scale@3.0": REQUIRED_EMPTY_30,
  "fixture:next/app-router/ignore-routes@3.0": RESPONSES_EMPTY,
  "fixture:next/app-router/ignore-routes@3.1": RESPONSES_EMPTY,
  "fixture:next/app-router/ignore-routes@3.2": RESPONSES_EMPTY,
  "fixture:next/app-router/ignore-routes-at-scale@3.0": RESPONSES_EMPTY,
  "fixture:next/app-router/ignore-routes-at-scale@3.1": RESPONSES_EMPTY,
  "fixture:next/app-router/ignore-routes-at-scale@3.2": RESPONSES_EMPTY,
  "fixture:next/app-router/mixed-schemas@3.0": GENERIC_COMPONENT_NAME,
  "fixture:next/app-router/mixed-schemas@3.1": GENERIC_COMPONENT_NAME,
  "fixture:next/app-router/mixed-schemas@3.2": GENERIC_COMPONENT_NAME,
  // One route per known bug; spec-validity-repros.test.ts checks each route on its own.
  "fixture:next/app-router/spec-validity-repros@3.0": "see spec-validity-repros.test.ts",
  "fixture:next/app-router/spec-validity-repros@3.1": "see spec-validity-repros.test.ts",
  "fixture:next/app-router/spec-validity-repros@3.2": "see spec-validity-repros.test.ts",
  "app:next-app-drizzle-zod": `${REQUIRED_EMPTY_30}; \`@add 409\` without a matching errorConfig template emits a dangling \`#/components/responses/409\``,
  "app:next-app-sandbox":
    "`@add 409` without a matching errorConfig template emits a dangling `#/components/responses/409`",
  "app:next-app-typescript": `${GENERIC_COMPONENT_NAME}; \`@response 201:Invoice\` references a TS type that is never emitted (dangling \`#/components/schemas/Invoice\`)`,
  "app:next-app-zod":
    "parameters carry both `example` and `examples` (internals #15); `@querystring` emitted next to `in: query` parameters, which 3.2 forbids; `@callback` with a non-exported Zod schema emits a dangling `#/components/callbacks/SubscriptionEventPayload`",
};

type FixtureCase = { label: string; fixturePath: string; openapiVersion: FixtureOpenApiVersion };

function discoverTemplateFixtures(): FixtureCase[] {
  const cases: FixtureCase[] = [];

  const walk = (directory: string) => {
    const templatesDir = path.join(directory, "templates");

    if (fs.existsSync(templatesDir)) {
      for (const fileName of fs.readdirSync(templatesDir).toSorted()) {
        const match = /^openapi-(.+)\.json$/.exec(fileName);

        if (match) {
          cases.push({
            label: `fixture:${path.relative(fixturesRoot, directory).split(path.sep).join("/")}@${match[1]}`,
            fixturePath: directory,
            openapiVersion: match[1] as FixtureOpenApiVersion,
          });
        }
      }
      return;
    }

    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(directory, entry.name));
      }
    }
  };

  walk(fixturesRoot);

  return cases.toSorted((a, b) => a.label.localeCompare(b.label));
}

/** Fixtures without `templates/` that carry their own config instead. */
const CONFIG_FIXTURES = [["fixture:next/app-router/cli-fail-on", "next/app-router/cli-fail-on"]];

function discoverCommittedAppSpecs() {
  const appsDir = path.join(repoRoot, "apps");

  return fs
    .readdirSync(appsDir)
    .toSorted()
    .map((app) => ({
      label: `app:${app}`,
      specPath: path.join(appsDir, app, "public/openapi.json"),
    }))
    .filter(({ specPath }) => fs.existsSync(specPath));
}

function testFor(label: string) {
  return KNOWN_INVALID[label] ? it.fails : it;
}

function describeKnownBug(label: string) {
  const bug = KNOWN_INVALID[label];
  return bug ? `${label} (known invalid: ${bug})` : label;
}

const templateFixtures = discoverTemplateFixtures();
const appSpecs = discoverCommittedAppSpecs();

describe("generated OpenAPI documents are valid for their version", () => {
  it("records known failures only for cases that exist", ({ expect }) => {
    const labels = new Set([
      ...templateFixtures.map((fixture) => fixture.label),
      ...CONFIG_FIXTURES.map(([label]) => label),
      ...appSpecs.map((app) => app.label),
    ]);
    const stale = Object.keys(KNOWN_INVALID).filter((label) => !labels.has(label));

    expect(stale, "KNOWN_INVALID lists cases that no longer exist").toEqual([]);
  });

  describe("integration fixtures", () => {
    for (const { label, fixturePath, openapiVersion } of templateFixtures) {
      testFor(label)(describeKnownBug(label), { timeout: 30_000 }, async () => {
        const { project, spec } = generateFixtureSpec({ fixturePath, openapiVersion });

        try {
          await expectValidOpenApiDocument(spec, label);
        } finally {
          project.cleanup();
        }
      });
    }

    for (const [label, fixture] of CONFIG_FIXTURES) {
      testFor(label)(describeKnownBug(label), { timeout: 30_000 }, async () => {
        const { project, spec } = await generateProjectSpec({
          projectPath: getProjectFixturePath(...fixture.split("/")),
        });

        try {
          await expectValidOpenApiDocument(spec, label);
        } finally {
          project.cleanup();
        }
      });
    }
  });

  describe("committed sample app specs", () => {
    for (const { label, specPath } of appSpecs) {
      testFor(label)(describeKnownBug(label), async () => {
        await expectValidOpenApiDocument(JSON.parse(fs.readFileSync(specPath, "utf-8")), label);
      });
    }
  });
});
