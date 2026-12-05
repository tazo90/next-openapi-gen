import { z } from "zod";

const paramsSchema = z.object({ itemId: z.uuid() });

/**
 * Get item
 * @pathParams paramsSchema
 * @response assetSchema
 * @openapi
 */
export async function GET() {
  return Response.json({});
}
