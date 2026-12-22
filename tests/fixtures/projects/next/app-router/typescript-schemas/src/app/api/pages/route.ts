/**
 * List users page
 * @response Page<TUser>
 * @openapi
 */
export async function GET() {
  return Response.json({ items: [], total: 0 });
}
