import type { Diagnostic } from "../shared/types.js";

type DiagnosticScope = Pick<Diagnostic, "filePath" | "routePath">;

export class DiagnosticsCollector {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly keys = new Set<string>();
  private readonly scopes: DiagnosticScope[] = [];

  /**
   * Record a diagnostic once. A diagnostic without a file or route takes them from the
   * innermost {@link withScope} call.
   */
  public add(diagnostic: Diagnostic): void {
    const scope = this.scopes.at(-1);
    const located: Diagnostic = {
      ...diagnostic,
      ...(!diagnostic.filePath && scope?.filePath ? { filePath: scope.filePath } : {}),
      ...(!diagnostic.routePath && scope?.routePath ? { routePath: scope.routePath } : {}),
    };

    const key = JSON.stringify([
      located.code,
      located.severity,
      located.message,
      located.filePath,
      located.routePath,
      located.metadata?.line,
    ]);
    if (this.keys.has(key)) {
      return;
    }
    this.keys.add(key);
    this.diagnostics.push(located);
  }

  /** Run `callback` with `scope` as the default location of the diagnostics it adds. */
  public withScope<T>(scope: DiagnosticScope, callback: () => T): T {
    this.scopes.push(scope);
    try {
      return callback();
    } finally {
      this.scopes.pop();
    }
  }

  public getAll(): Diagnostic[] {
    return [...this.diagnostics];
  }

  public hasAny(): boolean {
    return this.diagnostics.length > 0;
  }
}
