import type { OpenApiDocument } from "next-openapi-gen";
import { beforeAll, describe, it } from "vitest";

import { expectValidOpenApiDocument, isolatePath } from "../../helpers/spec-validation.js";
import {
  generateFixtureSpec,
  getProjectFixturePath,
  type FixtureOpenApiVersion,
} from "../../helpers/test-project.js";

/**
 * Each route in the `spec-validity-repros` fixture is a minimal shape that has produced an
 * invalid OpenAPI document. Every route is validated on its own (plus the components it
 * reaches), because the official schema validator stops at the first failing branch and one
 * invalid operation would otherwise mask the rest.
 *
 * KNOWN_INVALID entries run as `it.fails`; the fix PR for a bug removes its entries.
 */

const fixturePath = getProjectFixturePath("next", "app-router", "spec-validity-repros");
const versions = ["3.0", "3.1", "3.2"] as const satisfies readonly FixtureOpenApiVersion[];

const ALL_VERSIONS = (bug: string) => Object.fromEntries(versions.map((version) => [version, bug]));

const KNOWN_INVALID: Record<string, Partial<Record<FixtureOpenApiVersion, string>>> = {
  "/add-status": ALL_VERSIONS(
    "`@add 409` without a matching errorConfig template emits a dangling `#/components/responses/409`",
  ),
  "/callback": ALL_VERSIONS(
    "`@callback` naming a module-local Zod schema emits a dangling `#/components/callbacks/<name>`",
  ),
  "/generic": ALL_VERSIONS(
    "generic TS types become component keys like `Page<Person>` instead of a sanitized name (internals #9)",
  ),
  "/handler-only": ALL_VERSIONS(
    "operations with no annotated or inferred response emit `responses: {}` (summary 2.1)",
  ),
  "/null-union": {
    "3.0":
      'OpenAPI 3.0 output keeps `type: "null"` for `z.union([a, b, z.null()])` and `z.null()` (summary 1.13)',
  },
  "/param-examples": ALL_VERSIONS(
    "parameters carry both `example` and `examples`, which are mutually exclusive (internals #15)",
  ),
  "/querystring": {
    "3.2": "`@querystring` is emitted next to `in: query` parameters, which OpenAPI 3.2 forbids",
  },
  "/t-prefixed": ALL_VERSIONS(
    "TS types named `T` + capital letter are treated as generic parameters and never emitted, leaving a dangling `$ref` (summary 1.3)",
  ),
};

describe.each(versions)("spec validity repros (OpenAPI %s)", (openapiVersion) => {
  let spec: OpenApiDocument;

  beforeAll(() => {
    const generated = generateFixtureSpec({ fixturePath, openapiVersion });
    spec = generated.spec;
    generated.project.cleanup();
  });

  it("generates every repro route", ({ expect }) => {
    expect(Object.keys(spec.paths ?? {}).toSorted()).toEqual(Object.keys(KNOWN_INVALID).toSorted());
  });

  for (const routePath of Object.keys(KNOWN_INVALID).toSorted()) {
    const bug = KNOWN_INVALID[routePath]?.[openapiVersion];
    const test = bug ? it.fails : it;

    test(bug ? `${routePath} (known invalid: ${bug})` : routePath, async () => {
      await expectValidOpenApiDocument(
        isolatePath(spec, routePath),
        `${routePath}@${openapiVersion}`,
      );
    });
  }
});
