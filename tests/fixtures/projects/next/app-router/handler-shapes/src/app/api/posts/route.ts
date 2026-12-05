import { type Handler, withAuth } from "../../../lib/handler";
import { CreatePostSchema } from "../../../schemas/posts";

export const GET = withAuth(async (request: Request) => {
  const query = new URL(request.url).searchParams.get("q");
  return Response.json({ items: [], query }, { status: 200 });
});

export const POST = (async (request: Request) => {
  const input = CreatePostSchema.parse(await request.json());
  return Response.json({ id: "post_1", ...input }, { status: 201 });
}) satisfies Handler;
