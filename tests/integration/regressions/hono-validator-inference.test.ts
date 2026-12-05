import { describe, expect, it } from "vitest";

import { generateFixtureSpec, getProjectFixturePath } from "../../helpers/test-project.js";

const honoValidatorsFixture = getProjectFixturePath("hono", "validators");

function getRef(value: unknown): string | undefined {
  return (value as { $ref?: string } | undefined)?.$ref;
}

describe("Hono validator middleware request inference", () => {
  it("documents request bodies, query, path and header parameters from validators", () => {
    const { project, spec } = generateFixtureSpec({
      fixturePath: honoValidatorsFixture,
      openapiVersion: "3.1",
    });

    try {
      const createPost = spec.paths?.["/posts"]?.post;
      expect(getRef(createPost?.requestBody?.content?.["application/json"]?.schema)).toBe(
        "#/components/schemas/CreatePost",
      );

      const listPosts = spec.paths?.["/posts"]?.get;
      expect(
        listPosts?.parameters?.map((parameter) => `${parameter.in}:${parameter.name}`).toSorted(),
      ).toEqual(["header:x-tenant-id", "query:limit", "query:q"]);

      const updatePost = spec.paths?.["/posts/{postId}"]?.patch;
      expect(updatePost?.parameters).toEqual([
        expect.objectContaining({
          in: "path",
          name: "postId",
          required: true,
          schema: expect.objectContaining({ type: "string", format: "uuid" }),
        }),
      ]);
      expect(getRef(updatePost?.requestBody?.content?.["application/json"]?.schema)).toBe(
        "#/components/schemas/UpdatePost",
      );

      expect(Object.keys(spec.paths?.["/uploads"]?.post?.requestBody?.content ?? {})).toEqual([
        "multipart/form-data",
      ]);

      expect(
        getRef(
          spec.paths?.["/posts/{postId}"]?.put?.requestBody?.content?.["application/json"]?.schema,
        ),
      ).toBe("#/components/schemas/UpdatePost");
    } finally {
      project.cleanup();
    }
  });
});
