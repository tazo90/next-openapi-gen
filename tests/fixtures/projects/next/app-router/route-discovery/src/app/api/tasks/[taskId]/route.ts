/**
 * Get a task
 * @response TaskSummary
 */
export async function GET() {
  return Response.json({ id: "task_1" });
}

/**
 * Delete a task
 */
export async function DELETE() {
  return new Response(null, { status: 204 });
}
