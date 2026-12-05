import type { NodePath } from "@babel/traverse";
import * as t from "@babel/types";
import { describe, expect, it } from "vitest";

import {
  collectRouteExportBindings,
  getUnresolvedRouteExportDiagnostic,
  hasRouteExport,
  type RouteExportBinding,
} from "@workspace/openapi-core/frameworks/shared/route-exports.js";
import { traverse } from "@workspace/openapi-core/shared/babel-traverse.js";
import { parseTypeScriptFile } from "@workspace/openapi-core/shared/parse-typescript.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function collect(source: string): RouteExportBinding[] {
  const bindings: RouteExportBinding[] = [];
  traverse(parseTypeScriptFile(source), {
    ExportNamedDeclaration: (path: NodePath<t.ExportNamedDeclaration>) => {
      bindings.push(
        ...collectRouteExportBindings(path, "route.ts", (name) => METHODS.includes(name)),
      );
    },
  });
  return bindings;
}

function summarize(bindings: RouteExportBinding[]) {
  return bindings.map(({ exportName, handlerNode, unresolvedReason, source, dataTypes }) => ({
    exportName,
    handler: handlerNode?.type ?? null,
    unresolvedReason,
    source,
    summary: dataTypes.summary,
  }));
}

describe("collectRouteExportBindings", () => {
  it("resolves declarations and ignores non-method exports", () => {
    expect(
      summarize(
        collect(`
          /** List */
          export async function GET() {}
          /** Create */
          export const POST = async () => {}, helper = 1;
          export function notAMethod() {}
          export class Thing {}
          export type PUT = string;
        `),
      ),
    ).toEqual([
      { exportName: "GET", handler: "FunctionDeclaration", summary: "List" },
      { exportName: "POST", handler: "VariableDeclarator", summary: "Create" },
    ]);
  });

  it("follows local export specifiers and falls back to the declaration's JSDoc", () => {
    expect(
      summarize(
        collect(`
          /** List items */
          async function list() {}
          /** Create item */
          const create = async () => {};
          const { DELETE: remove } = makeHandlers();
          declare function declared(): void;
          export { list as GET, create as POST, remove as DELETE, declared as PUT };
          /** Patch from export */
          export { list as "PATCH" };
          export { list as other };
        `),
      ),
    ).toEqual([
      { exportName: "GET", handler: "FunctionDeclaration", summary: "List items" },
      { exportName: "POST", handler: "VariableDeclarator", summary: "Create item" },
      { exportName: "DELETE", handler: null, unresolvedReason: "destructured", summary: "" },
      { exportName: "PUT", handler: null, unresolvedReason: "unknown-binding", summary: "" },
      { exportName: "PATCH", handler: "FunctionDeclaration", summary: "Patch from export" },
    ]);
  });

  it("marks re-exports, imported bindings, and destructured exports as unresolved", () => {
    expect(
      summarize(
        collect(`
          import handler, { other } from "./handlers";
          import * as ns from "./ns";
          export { GET, POST as PUT } from "./methods";
          export * as everything from "./all";
          export { handler as POST, other as PATCH, ns as OPTIONS };
          export const { DELETE, fetch: HEAD = fallback, ...rest } = server;
          export const [first] = list;
        `),
      ),
    ).toEqual([
      {
        exportName: "GET",
        handler: null,
        unresolvedReason: "re-export",
        source: "./methods",
        summary: "",
      },
      {
        exportName: "PUT",
        handler: null,
        unresolvedReason: "re-export",
        source: "./methods",
        summary: "",
      },
      {
        exportName: "POST",
        handler: null,
        unresolvedReason: "imported",
        source: "./handlers",
        summary: "",
      },
      {
        exportName: "PATCH",
        handler: null,
        unresolvedReason: "imported",
        source: "./handlers",
        summary: "",
      },
      {
        exportName: "OPTIONS",
        handler: null,
        unresolvedReason: "imported",
        source: "./ns",
        summary: "",
      },
      { exportName: "DELETE", handler: null, unresolvedReason: "destructured", summary: "" },
      { exportName: "HEAD", handler: null, unresolvedReason: "destructured", summary: "" },
    ]);
  });
});

describe("getUnresolvedRouteExportDiagnostic", () => {
  it("explains why a handler body was not analyzed", () => {
    const [reExported, imported, destructured, unknown] = collect(`
      import { h } from "./h";
      export { GET } from "./methods";
      export { h as POST };
      export const { PUT } = server;
      declare function declared(): void;
      export { declared as DELETE };
    `);

    expect(getUnresolvedRouteExportDiagnostic(reExported)).toMatchObject({
      code: "route-handler-unresolved",
      severity: "warning",
      message: expect.stringContaining('re-exported from "./methods"'),
      metadata: { exportName: "GET", reason: "re-export", source: "./methods" },
    });
    expect(getUnresolvedRouteExportDiagnostic(imported)?.message).toContain('imported from "./h"');
    expect(getUnresolvedRouteExportDiagnostic(destructured)?.message).toContain(
      "destructured from an object",
    );
    expect(getUnresolvedRouteExportDiagnostic(unknown)?.message).toContain(
      "has no local declaration",
    );
  });

  it("stays quiet for resolved handlers and documented responses", () => {
    const bindings = collect(`
      export function GET() {}
      /** @response Item */
      export { POST } from "./a";
      /** @responseSet common */
      export { PUT } from "./a";
      /** @response 204 */
      export { DELETE } from "./a";
    `);

    expect(bindings.map((binding) => getUnresolvedRouteExportDiagnostic(binding))).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("hasRouteExport", () => {
  it.each([
    ["export async function GET() {}", true],
    ["export const POST: Handler = handler;", true],
    ["export const { GET, POST } = handlers();", true],
    ["export const { fetch: GET } = server;", true],
    ["export { handler as GET };", true],
    ['export { GET } from "./x";', true],
    ["export const helper = 1;", false],
    ["export { helper };", false],
    ["const GET = 1;", false],
  ])("%s -> %s", (content, expected) => {
    expect(hasRouteExport(content, METHODS)).toBe(expected);
  });
});
