/**
 * Extra status code without an errorConfig template
 * @response Ok
 * @add 409
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
