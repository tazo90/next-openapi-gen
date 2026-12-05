import { z } from "zod";

export const isoDateTime = z.iso.datetime();

export const currencySchema = z.object({
  code: z.string(),
  name: z.string(),
});

export const assetSchema = z.object({
  id: z.string(),
  purchasedAt: isoDateTime,
  price: z.object({ amount: z.number(), currency: currencySchema }),
});

export const currenciesResponseSchema = z.object({
  data: z.array(currencySchema),
});

export const noteInput = z.object({ rating: z.number().int() });
