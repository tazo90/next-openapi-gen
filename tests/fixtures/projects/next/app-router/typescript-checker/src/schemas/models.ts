import type { StepUp } from "../lib/external";

export interface Address {
  street: string;
}

export type Meta = {
  createdBy: string;
};

// Intersection -> resolved by the TypeScript checker, not the Babel AST walker.
export type Order = Meta & {
  /** Billing address */
  billing: Address;
  shipping: Address;
  page?: number;
  flag?: boolean;
  note: string | null | undefined;
};

// `StepUp` is declared outside schemaDir, so the checker resolves it.
export interface UsesExternal {
  stepUp: StepUp;
}
