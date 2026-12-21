import { z } from "zod";

export const isoDateTime = z.string().min(1);

export const currencySchema = z.string().regex(/^[A-Z]{3}$/);

export const invoiceSchema = z.object({
  id: z.string(),
  issuedAt: isoDateTime,
  currency: currencySchema,
});

export const noteInput = z.object({ text: z.string() });
