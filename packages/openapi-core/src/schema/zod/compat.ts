export const ZOD_IMPORT_PATHS = ["zod", "zod/v3", "zod/v4", "zod/mini", "zod/v4/mini"] as const;

export function isZodImportPath(importPath: string): boolean {
  return ZOD_IMPORT_PATHS.includes(importPath as (typeof ZOD_IMPORT_PATHS)[number]);
}

/** One Zod namespace binding (`z`) or every binding a file declares (`z`, `zm`). */
export type ZodLocalNames = string | readonly string[];

/** Whether `name` refers to a Zod namespace. `z` is always accepted. */
export function isZodBindingName(name: string, zodLocalNames: ZodLocalNames = "z"): boolean {
  if (name === "z") return true;
  return typeof zodLocalNames === "string" ? name === zodLocalNames : zodLocalNames.includes(name);
}
