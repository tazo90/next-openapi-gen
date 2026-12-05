import path from "node:path";

import ora from "ora";

import type { Diagnostic, DiagnosticFailOn } from "@workspace/openapi-core";
import { generateProject, watchProject } from "@workspace/openapi-core";

import { createDefaultGenerationAdapters } from "../../default-adapters.js";

export type GenerateOptions = {
  config?: string;
  failOn?: DiagnosticFailOn;
  template?: string;
  watch?: boolean;
};

export async function generate(options: GenerateOptions): Promise<void> {
  const configPath = options.config ?? options.template;
  const spinner = ora("Generating specification(s)...\n").start();
  const adapters = createDefaultGenerationAdapters();
  if (options.watch) {
    spinner.info("Watching for route and schema changes...");
    await watchProject({
      adapters,
      configPath,
    });
    return;
  }

  const result = await generateProject({
    adapters,
    configPath,
  });

  const artifactPaths = result.artifacts.map((artifact) => artifact.path);
  const listedPaths = artifactPaths.length > 0 ? artifactPaths : [result.outputFile];
  spinner.succeed(
    `Specifications generated:\n${listedPaths.map((filePath) => `  ${filePath}`).join("\n")}`,
  );
  printDiagnostics(result.diagnostics ?? []);

  const failOn = options.failOn ?? result.diagnosticsFailOn;
  if (shouldFailOnDiagnostics(result.diagnostics, failOn)) {
    throw new Error(`OpenAPI generation failed because diagnostics matched --fail-on ${failOn}.`);
  }
}

function printDiagnostics(diagnostics: Diagnostic[]): void {
  if (diagnostics.length === 0) {
    return;
  }

  const grouped = {
    error: diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    warning: diagnostics.filter((diagnostic) => diagnostic.severity === "warning"),
    info: diagnostics.filter((diagnostic) => diagnostic.severity === "info"),
  };

  const lines = ["", "OpenAPI diagnostics:"];
  for (const severity of ["error", "warning", "info"] as const) {
    const items = grouped[severity];
    if (items.length === 0) {
      continue;
    }

    lines.push(`  ${severity}: ${items.length}`);
    for (const diagnostic of items) {
      lines.push(`    - ${formatDiagnostic(diagnostic)}`);
    }
  }

  process.stderr.write(`${lines.join("\n")}\n`);
}

/** `code file:line route [identifier]: message`, leaving out the parts that are unknown. */
function formatDiagnostic(diagnostic: Diagnostic): string {
  const metadata = diagnostic.metadata ?? {};
  const line = typeof metadata.line === "number" ? metadata.line : undefined;
  const file = diagnostic.filePath
    ? `${toDisplayPath(diagnostic.filePath)}${line === undefined ? "" : `:${line}`}`
    : undefined;
  const identifier = [metadata.schema, metadata.schemaName, metadata.typeName].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const location = [
    diagnostic.code,
    file,
    diagnostic.routePath,
    identifier ? `[${identifier}]` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return `${location}: ${diagnostic.message}`;
}

function toDisplayPath(filePath: string): string {
  if (!path.isAbsolute(filePath)) {
    return filePath;
  }
  const relative = path.relative(process.cwd(), filePath);
  return relative.startsWith("..") || path.isAbsolute(relative) ? filePath : relative;
}

function shouldFailOnDiagnostics(
  diagnostics: Diagnostic[],
  failOn: DiagnosticFailOn | undefined,
): boolean {
  switch (failOn) {
    case "error":
      return diagnostics.some((diagnostic) => diagnostic.severity === "error");
    case "warning":
      return diagnostics.some(
        (diagnostic) => diagnostic.severity === "error" || diagnostic.severity === "warning",
      );
    case "never":
    case undefined:
      return false;
    default: {
      const exhaustiveCheck: never = failOn;
      return exhaustiveCheck;
    }
  }
}
