/**
 * Three-way union with null and a bare null
 * @body NullUnion
 * @response Ok
 * @openapi
 */
export async function POST() {
  return Response.json({ ok: true });
}
