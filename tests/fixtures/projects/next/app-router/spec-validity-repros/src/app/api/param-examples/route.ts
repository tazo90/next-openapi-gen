/**
 * Header parameter with an explicit example
 * @header TraceHeaders
 * @examples header:{"X-Request-Id":"req_123"}
 * @response Ok
 * @openapi
 */
export async function GET() {
  return Response.json({ ok: true });
}
