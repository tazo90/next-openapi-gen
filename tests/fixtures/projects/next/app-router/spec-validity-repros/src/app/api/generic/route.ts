/**
 * Generic TS type as a response
 * @response Page<Person>
 * @openapi
 */
export async function GET() {
  return Response.json({ items: [], total: 0 });
}
