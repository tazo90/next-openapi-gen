/**
 * Create task
 * @body CreateTaskBodySchema
 * @response 201:TaskSchema
 * @tag Tasks
 * @openapi
 */
export async function POST() {
  return Response.json({}, { status: 201 });
}
