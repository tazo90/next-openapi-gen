import { findPost } from "../../../../lib/handler";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!request.headers.get("authorization")) {
    return new Response(null, { status: 401 });
  }

  const { id } = await params;
  const post = await findPost(id);
  if (!post) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  return Response.json(post);
}
