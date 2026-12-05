/**
 * List orders
 * @query OmitQuery
 * @response Shape
 * @openapi
 */
export async function GET() {
  return Response.json({ kind: "circle", radius: 1 });
}

/**
 * Create a thing
 * @body Thing
 * @response Thing
 * @openapi
 */
export async function POST() {
  return Response.json({});
}
