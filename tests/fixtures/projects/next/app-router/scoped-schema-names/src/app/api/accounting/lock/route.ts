import { z } from "zod";

import { providerSchema } from "../../../../lib/sync";

const lockParamsSchema = z.object({ provider: providerSchema });

/**
 * Lock the books
 * @queryParams lockParamsSchema
 * @body lockInputSchema
 * @response lockInputSchema
 * @openapi
 */
export async function POST() {
  return Response.json({});
}
