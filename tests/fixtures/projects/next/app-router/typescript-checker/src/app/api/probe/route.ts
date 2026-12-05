import { keptWrite } from "../../../lib/external";

/**
 * Probe a kept write
 * @openapi
 */
export async function GET() {
  return Response.json(await keptWrite("probe"), { status: 200 });
}
