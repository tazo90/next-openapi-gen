import { z } from "zod";

import { money } from "./money";

export const ProductSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).describe("Display name"),
  price: money,
  tags: z.array(z.string()).default([]),
  discontinuedAt: z.iso.datetime().nullable(),
});

export const CreateProductSchema = ProductSchema.omit({ id: true, discontinuedAt: true });

export const ProductListQuery = z.object({
  search: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

export const CategorySchema = z.object({
  name: z.string(),
  get children() {
    return z.array(CategorySchema);
  },
});
