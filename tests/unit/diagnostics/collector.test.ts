import { describe, expect, it } from "vitest";

import { DiagnosticsCollector } from "@workspace/openapi-core/diagnostics/collector.js";

describe("DiagnosticsCollector", () => {
  it("stores diagnostics for later reporting", () => {
    const collector = new DiagnosticsCollector();

    collector.add({
      code: "missing-path-params-type",
      severity: "warning",
      message: "Missing @pathParams type",
      routePath: "/users/{id}",
    });

    expect(collector.hasAny()).toBe(true);
    expect(collector.getAll()).toEqual([
      {
        code: "missing-path-params-type",
        severity: "warning",
        message: "Missing @pathParams type",
        routePath: "/users/{id}",
      },
    ]);
  });

  it("records a repeated diagnostic once", () => {
    const collector = new DiagnosticsCollector();
    const diagnostic = {
      code: "unknown-zod-method",
      severity: "warning" as const,
      message: 'Unknown Zod chain method "exclude"',
      filePath: "src/schemas/portal.ts",
      metadata: { line: 82 },
    };

    collector.add(diagnostic);
    collector.add({ ...diagnostic, metadata: { line: 82 } });
    collector.add({ ...diagnostic, metadata: { line: 154 } });

    expect(collector.getAll().map(({ metadata }) => metadata?.line)).toEqual([82, 154]);
  });

  it("fills a missing file and route from the innermost scope", () => {
    const collector = new DiagnosticsCollector();

    const result = collector.withScope(
      { filePath: "src/app/api/users/route.ts", routePath: "/users" },
      () => {
        collector.add({ code: "schema-not-found", severity: "warning", message: "Missing User" });
        collector.add({
          code: "unknown-zod-method",
          severity: "warning",
          message: "Unknown method",
          filePath: "src/schemas/user.ts",
        });
        return "done";
      },
    );
    collector.add({ code: "schema-dir-empty", severity: "info", message: "Empty" });

    expect(result).toBe("done");
    expect(collector.getAll()).toEqual([
      {
        code: "schema-not-found",
        severity: "warning",
        message: "Missing User",
        filePath: "src/app/api/users/route.ts",
        routePath: "/users",
      },
      {
        code: "unknown-zod-method",
        severity: "warning",
        message: "Unknown method",
        filePath: "src/schemas/user.ts",
        routePath: "/users",
      },
      { code: "schema-dir-empty", severity: "info", message: "Empty" },
    ]);
  });
});
