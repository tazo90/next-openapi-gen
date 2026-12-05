import { CatalogItemSchema, CatalogItemUpdateSchema } from "../../../../../schemas/catalog";

/**
 * Get a catalog item
 * @operationId getCatalogItem
 * @tag Catalog
 * @pathParams CatalogItemIdParams
 * @response CatalogItemSchema
 * @openapi
 */
export async function GET() {
  return Response.json(CatalogItemSchema.parse({}));
}

/**
 * Update a catalog item
 * @operationId updateCatalogItem
 * @tag Catalog
 * @pathParams CatalogItemIdParams
 * @body CatalogItemUpdateSchema
 * @response CatalogItemSchema
 * @openapi
 */
export async function PATCH(request: Request) {
  const body = CatalogItemUpdateSchema.parse(await request.json());
  return Response.json(body);
}
