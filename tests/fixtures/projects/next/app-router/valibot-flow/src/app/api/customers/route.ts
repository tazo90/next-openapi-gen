/**
 * Register a customer
 * @body CustomerSchema
 * @response 201:CustomerSchema
 * @tag Customers
 * @openapi
 */
export async function POST() {
  return Response.json({}, { status: 201 });
}
