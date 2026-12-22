// Lives outside `schemaDir`, so schemas reach it only through the TypeScript checker.

export type StepUp = {
  /** Maximum authentication age in seconds. */
  maxAge?: number;
  acrValues?: string[];
};

export interface KeptWrite {
  key: string;
  /** Milliseconds the write stayed visible. */
  keptMs: number;
  tags?: string[];
}

export async function keptWrite(key: string): Promise<KeptWrite> {
  return { key, keptMs: 0 };
}
