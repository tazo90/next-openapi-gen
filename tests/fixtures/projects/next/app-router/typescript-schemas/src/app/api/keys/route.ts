/**
 * Search with an API key
 * @header ApiKeyHeaders
 * @query PickQuery
 * @response Child
 * @openapi
 */
export async function GET() {
  return Response.json({ id: "1", name: "n", ro: "r" });
}
