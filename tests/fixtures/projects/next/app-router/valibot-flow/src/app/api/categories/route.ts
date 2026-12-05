/**
 * Category tree
 * @response CategoryTreeSchema
 * @tag Catalog
 * @openapi
 */
export async function GET() {
  return Response.json({ roots: [] });
}
