import fs from "fs";
import os from "os";
import path from "path";

import { describe, expect, it } from "vitest";

import { createDocumentFromTemplate } from "@workspace/openapi-core/openapi/document.js";
import { getOpenApiVersionProcessor } from "@workspace/openapi-core/openapi/version-processor.js";
import { ZodSchemaConverter } from "@workspace/openapi-core/schema/zod/zod-converter.js";

// https://github.com/tazo90/next-openapi-gen/issues/246
const ISSUE_SCHEMA = `
import { z } from "zod";

export const itemQuerySchema = z.object({
  unlimited: z.literal(-1),
  direction: z.literal([-1, 1]),
  limit: z.literal(["auto", 0]),
});
`;

describe("z.literal with signed numbers and mixed values (issue #246)", () => {
  it.each(["3.0", "3.1"] as const)("keeps every literal value in OpenAPI %s", (version) => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "nxog-zod-literal-"));
    fs.writeFileSync(path.join(testDir, "items.ts"), ISSUE_SCHEMA.trim());

    try {
      const raw = new ZodSchemaConverter(testDir).convertZodSchemaToOpenApi("itemQuerySchema");
      const processed = getOpenApiVersionProcessor(version).finalize(
        createDocumentFromTemplate({
          openapi: version === "3.0" ? "3.0.0" : "3.1.0",
          info: { title: "t", version: "1" },
          paths: {},
          components: { schemas: { itemQuerySchema: raw! } },
        }),
      );

      const schema = processed.components?.schemas?.itemQuerySchema;
      expect(schema?.properties).toEqual({
        unlimited: { type: "integer", enum: [-1] },
        direction: { type: "integer", enum: [-1, 1] },
        limit: { enum: ["auto", 0] },
      });
      expect(schema?.required).toEqual(["unlimited", "direction", "limit"]);
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });
});
