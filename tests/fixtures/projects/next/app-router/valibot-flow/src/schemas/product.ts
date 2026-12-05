import * as v from "valibot";

import { IdSchema, MoneySchema, PaginationQuerySchema } from "./shared";

export enum ProductStatus {
  Draft = "draft",
  Active = "active",
  Archived = "archived",
}

export const ProductSchema = v.object({
  id: IdSchema,
  sku: v.pipe(v.string(), v.regex(/^[A-Z]{3}-\d{4}$/), v.examples(["ABC-1234"])),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120), v.title("Product name")),
  price: MoneySchema,
  status: v.enum(ProductStatus),
  tags: v.optional(v.array(v.pipe(v.string(), v.slug())), []),
  dimensions: v.optional(v.tuple([v.number(), v.number(), v.number()])),
  attributes: v.optional(v.record(v.string(), v.union([v.string(), v.number(), v.boolean()]))),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
});

export type Product = v.InferOutput<typeof ProductSchema>;

export const CreateProductSchema = v.omit(ProductSchema, ["id", "createdAt"]);

export const UpdateProductSchema = v.partial(CreateProductSchema);

export const ProductListQuerySchema = v.object({
  ...PaginationQuerySchema.entries,
  status: v.optional(v.picklist(["draft", "active", "archived"])),
  q: v.optional(v.pipe(v.string(), v.minLength(2))),
});

export const ProductListSchema = v.object({
  items: v.array(ProductSchema),
  total: v.pipe(v.number(), v.integer()),
});
