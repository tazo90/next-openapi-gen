import { z } from "zod";

const paramsSchema = z.object({ otherId: z.string().min(3) });

/**
 * Get other
 * @pathParams paramsSchema
 * @response assetSchema
 * @openapi
 */
export async function GET() {
  return Response.json({});
}
