import { z } from "zod";

export const PriceSchema = z.object({
  amount: z.number().min(0),
  currency: z.string().length(3),
});

export const CatalogItemIdParams = z.object({
  itemId: z.string().describe("Catalog item identifier"),
});

export const CatalogItemSchema = z.object({
  id: z.string(),
  kind: z.literal("item"),
  // 3-way union with null: 3.0 needs `nullable` on the remaining branches.
  sku: z.union([z.string(), z.number(), z.null()]),
  // Bare null.
  archivedMarker: z.null(),
  // Nullable reference: 3.0 ignores `$ref` siblings, so it needs an `allOf` wrapper.
  price: PriceSchema.nullable(),
  salePrice: PriceSchema.nullable().describe("Discounted price, if any"),
  // Nullable enum must list `null`.
  status: z.enum(["draft", "published"]).nullable(),
  // Schema `examples` arrays: 3.0 takes a single `example`.
  label: z.string().meta({ examples: ["Desk lamp", "Floor lamp"] }),
  // Tuples use `prefixItems` in 3.1.
  dimensions: z.tuple([z.number(), z.number(), z.number()]),
  tags: z.record(z.string(), z.string().nullable()),
  variants: z.array(z.union([PriceSchema, z.string(), z.null()])).optional(),
});

export const CatalogItemUpdateSchema = CatalogItemSchema.pick({
  sku: true,
  price: true,
  status: true,
  label: true,
}).partial();
