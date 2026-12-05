import type { Meta } from "../../../../schemas/tasks/types";

/**
 * Get task metadata
 * @response Meta
 */
export async function GET() {
  const meta: Meta = { assignee: "me" };
  return Response.json(meta);
}
