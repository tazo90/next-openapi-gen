import type { NodePath } from "@babel/traverse";
import * as t from "@babel/types";

import { traverse } from "../../shared/babel-traverse.js";
import { isZodImportPath } from "./compat.js";

type ZodImportProcessingResult = {
  importedModules: Record<string, string>;
  drizzleZodImports: string[];
  /**
   * Local name used for the `z` binding from the `zod` package, if any.
   * Supports `import { z } from "zod"`, `import { z as zod } from "zod"`,
   * `import * as z from "zod"`, and `import z from "zod"`.
   * Defaults to `"z"` for files that don't import `z` (e.g. barrel re-exports).
   */
  zodLocalName: string;
  /**
   * Every local binding that refers to a Zod namespace in this file, in source order.
   * A file can import both `{ z } from "zod"` and `* as zm from "zod/mini"`.
   */
  zodLocalNames: string[];
  /** Import path for the Zod package when present (`zod`, `zod/mini`, etc.). */
  zodImportSource?: string;
};

export function processImports(ast: t.File): ZodImportProcessingResult {
  const importedModules: Record<string, string> = {};
  const drizzleZodImports = new Set<string>();
  const zodLocalNames: string[] = [];
  let zodImportSource: string | undefined;

  traverse(ast, {
    ImportDeclaration: (path: NodePath<t.ImportDeclaration>) => {
      const source = path.node.source.value;

      if (source === "drizzle-zod") {
        path.node.specifiers.forEach((specifier: t.ImportDeclaration["specifiers"][number]) => {
          if (t.isImportSpecifier(specifier) || t.isImportDefaultSpecifier(specifier)) {
            drizzleZodImports.add(specifier.local.name);
          }
        });
      }

      if (isZodImportPath(source)) {
        zodImportSource = source;
        path.node.specifiers.forEach((specifier: t.ImportDeclaration["specifiers"][number]) => {
          if (t.isImportSpecifier(specifier)) {
            // `{ z }` or `{ z as zod }` — imported === "z"
            const imported = specifier.imported;
            const importedName = t.isIdentifier(imported)
              ? imported.name
              : t.isStringLiteral(imported)
                ? imported.value
                : "";
            if (importedName === "z") {
              zodLocalNames.push(specifier.local.name);
            }
          } else if (
            t.isImportDefaultSpecifier(specifier) ||
            t.isImportNamespaceSpecifier(specifier)
          ) {
            // `import z from "zod"` or `import * as zod from "zod"`.
            zodLocalNames.push(specifier.local.name);
          }
        });
      }

      path.node.specifiers.forEach((specifier: t.ImportDeclaration["specifiers"][number]) => {
        if (t.isImportSpecifier(specifier) || t.isImportDefaultSpecifier(specifier)) {
          importedModules[specifier.local.name] = source;
        }
      });
    },
  });

  const result: ZodImportProcessingResult = {
    importedModules,
    drizzleZodImports: [...drizzleZodImports],
    zodLocalName: zodLocalNames.at(-1) ?? "z",
    zodLocalNames: zodLocalNames.length > 0 ? [...new Set(zodLocalNames)] : ["z"],
  };
  if (zodImportSource) {
    result.zodImportSource = zodImportSource;
  }
  return result;
}
