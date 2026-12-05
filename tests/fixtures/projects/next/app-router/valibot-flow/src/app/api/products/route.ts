import * as v from "valibot";

import { CreateProductSchema } from "../../../schemas/product";

/**
 * List products
 * @queryParams ProductListQuerySchema
 * @response ProductListSchema
 * @tag Products
 * @openapi
 */
export async function GET() {
  return Response.json({ items: [], total: 0 });
}

/**
 * Create a product
 * @response 201:ProductSchema
 * @tag Products
 * @openapi
 */
export async function POST(request: Request) {
  const input = v.parse(CreateProductSchema, await request.json());
  return Response.json(input, { status: 201 });
}
