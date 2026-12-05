/**
 * Get a project
 * @response ProjectSummary
 */
export async function GET(_request: Request, context: RouteContext<"/api/projects/[projectId]">) {
  const { projectId } = await context.params;
  return Response.json({ id: projectId });
}

/**
 * Archive a project
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  await params;
  return new Response(null, { status: 204 });
}
