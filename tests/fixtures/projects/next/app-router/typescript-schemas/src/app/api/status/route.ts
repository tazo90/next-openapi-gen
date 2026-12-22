/**
 * Read an approval
 * @response ApprovalView
 * @openapi
 */
export async function GET() {
  return Response.json({ status: { type: "denied", reason: "no" } });
}
