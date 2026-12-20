import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const zodOnlyFixture = getProjectFixturePath("next", "app-router", "zod-only-coverage");

function collectBareSingleAllOf(value: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    value.forEach((item) => collectBareSingleAllOf(item, found));
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (
      Array.isArray(record.allOf) &&
      record.allOf.length === 1 &&
      Object.keys(record).length === 1
    ) {
      found.push(record);
    }
    Object.values(record).forEach((item) => collectBareSingleAllOf(item, found));
  }
  return found;
}

describe("single-member allOf wrappers", () => {
  it.each(["3.0", "3.1", "3.2"] as const)(
    "emits a plain $ref for an optional schema reference (%s)",
    (openapiVersion) => {
      const { project, spec } = generateFixtureSpec({
        fixturePath: zodOnlyFixture,
        openapiVersion,
      });

      try {
        expect(collectBareSingleAllOf(spec)).toEqual([]);
        // `next: SafeRedirectPathSchema.optional()`
        const query = spec.components?.schemas?.OAuthStartQuerySchema;
        expect(query?.properties?.next).toEqual({
          $ref: "#/components/schemas/SafeRedirectPathSchema",
        });
      } finally {
        project.cleanup();
      }
    },
  );
});
