/**
 * querystring next to query parameters
 * @params PageQuery
 * @querystring SearchFilter as advancedQuery
 * @response Ok
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
