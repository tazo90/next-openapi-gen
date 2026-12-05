import * as v from "valibot";

import { IdSchema, MoneySchema } from "./shared";

export const AddItemActionSchema = v.object({
  type: v.literal("add"),
  productId: IdSchema,
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(99)),
});

export const RemoveItemActionSchema = v.object({
  type: v.literal("remove"),
  productId: IdSchema,
});

export const ClearCartActionSchema = v.object({
  type: v.literal("clear"),
});

export const CartActionSchema = v.variant("type", [
  AddItemActionSchema,
  RemoveItemActionSchema,
  ClearCartActionSchema,
]);

export const CartSchema = v.object({
  id: IdSchema,
  items: v.array(
    v.object({
      productId: IdSchema,
      quantity: v.number(),
      unitPrice: MoneySchema,
    }),
  ),
  discountCode: v.nullish(v.pipe(v.string(), v.regex(/^[A-Z0-9]{4,12}$/))),
  updatedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
});
