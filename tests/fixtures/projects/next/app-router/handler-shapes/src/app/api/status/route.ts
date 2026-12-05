import type { Handler } from "../../../lib/handler";
import { UpdatePostSchema } from "../../../schemas/posts";

export const GET = () => Response.json({ ok: true }, { status: 200 });

export const PUT: Handler = async (request) => {
  const input = UpdatePostSchema.parse(await request.json());
  return Response.json({ ok: true, ...input }, { status: 200 });
};
