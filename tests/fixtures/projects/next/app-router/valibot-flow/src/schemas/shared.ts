import * as v from "valibot";

export const CURRENCIES = ["EUR", "USD", "GBP"] as const;

export const IdSchema = v.pipe(v.string(), v.uuid(), v.description("Resource identifier"));

export const MoneySchema = v.object({
  amount: v.pipe(v.number(), v.integer(), v.minValue(0), v.description("Amount in minor units")),
  currency: v.picklist(CURRENCIES),
});

/** Query strings arrive as text; the handler reads numbers after the transform. */
const PageNumberSchema = v.pipe(v.string(), v.digits(), v.transform(Number), v.integer(), v.minValue(1));

export const PaginationQuerySchema = v.object({
  page: v.optional(PageNumberSchema, "1"),
  limit: v.optional(v.pipe(v.string(), v.transform(Number), v.number(), v.maxValue(100))),
});
