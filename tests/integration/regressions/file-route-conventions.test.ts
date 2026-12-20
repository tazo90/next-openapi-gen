import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const cases = [
  {
    framework: "sveltekit",
    paths: {
      "/api/{lang}/items": ["get", "sveltekitListItems"],
      "/api/items": ["get", "sveltekitListItemsWithoutLang"],
      "/api/items/{id}": ["get", "sveltekitGetItem"],
      "/api/files/{path}": ["get", "sveltekitReadFile"],
      "/api/files": ["get", "sveltekitReadFileWithoutPath"],
      "/api/health": ["get", "sveltekitHealth"],
      "/sitemap.xml": ["get", "sveltekitSitemap"],
    },
  },
  {
    framework: "remix",
    paths: {
      "/api/files/{splat}": ["get", "remixReadFile"],
      "/sitemap.xml": ["get", "remixSitemap"],
      "/api/session": ["get", "remixGetSession"],
      "/api/users/{id}/edit": ["patch", "remixEditUser"],
      "/{lang}/api/about": ["get", "remixGetAbout"],
      "/api/about": ["get", "remixGetAboutWithoutLang"],
    },
  },
  {
    framework: "tanstack",
    paths: {
      "/files/{_splat}": ["get", "tanstackReadFile"],
      "/posts": ["get", "tanstackListPosts"],
      "/posts/{postId}/edit": ["post", "tanstackEditPost"],
      "/script.js": ["get", "tanstackScript"],
      "/{lang}/about": ["get", "tanstackGetAbout"],
      "/about": ["get", "tanstackGetAboutWithoutLang"],
      "/stats": ["get", "tanstackStats"],
    },
  },
] as const;

describe("file-route naming conventions", () => {
  it.each(cases)(
    "maps $framework route files to valid OpenAPI paths",
    async ({ framework, paths }) => {
      const { project, spec } = generateFixtureSpec({
        fixturePath: getProjectFixturePath(framework, "file-route-conventions"),
        openapiVersion: "3.1",
      });

      try {
        expect(Object.keys(spec.paths ?? {}).toSorted()).toEqual(Object.keys(paths).toSorted());
        for (const [routePath, [method, operationId]] of Object.entries(paths)) {
          expect(spec.paths?.[routePath]?.[method]).toMatchObject({ operationId });
        }

        const result = await new Validator().validate(spec);
        expect(result).toEqual({ valid: true });
      } finally {
        project.cleanup();
      }
    },
  );
});
