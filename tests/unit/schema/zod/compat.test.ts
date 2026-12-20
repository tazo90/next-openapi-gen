import { describe, expect, it } from "vitest";

import {
  ZOD_IMPORT_PATHS,
  isZodBindingName,
  isZodImportPath,
} from "@workspace/openapi-core/schema/zod/compat.js";

describe("zod compat helpers", () => {
  it("recognizes supported zod import paths", () => {
    expect(ZOD_IMPORT_PATHS).toEqual(["zod", "zod/v3", "zod/v4", "zod/mini", "zod/v4/mini"]);
    expect(isZodImportPath("zod")).toBe(true);
    expect(isZodImportPath("zod/v3")).toBe(true);
    expect(isZodImportPath("zod/v4")).toBe(true);
    expect(isZodImportPath("zod/mini")).toBe(true);
    expect(isZodImportPath("zod/v4/mini")).toBe(true);
    expect(isZodImportPath("zod/v5")).toBe(false);
    expect(isZodImportPath("./zod")).toBe(false);
  });

  it("matches one or several Zod bindings and always accepts z", () => {
    expect(isZodBindingName("z")).toBe(true);
    expect(isZodBindingName("zod", "zod")).toBe(true);
    expect(isZodBindingName("zm", ["z", "zm"])).toBe(true);
    expect(isZodBindingName("v", ["z", "zm"])).toBe(false);
    expect(isZodBindingName("v")).toBe(false);
  });
});
