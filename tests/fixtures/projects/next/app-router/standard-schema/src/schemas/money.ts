import { z } from "zod";

/** `.meta({ id })` makes Zod emit this as a shared `$defs` entry. */
export const money = z
  .object({
    amount: z.number().nonnegative(),
    currency: z.string().length(3),
  })
  .meta({ id: "Money", description: "An amount in a currency" });
