import { safeParse } from "valibot";

import { CartActionSchema } from "../../../schemas/cart";

/**
 * Apply a cart action
 * @response CartSchema
 * @tag Cart
 * @openapi
 */
export async function POST(request: Request) {
  const result = safeParse(CartActionSchema, await request.json());
  if (!result.success) {
    return Response.json({ error: "Invalid action" }, { status: 400 });
  }
  return Response.json({});
}
