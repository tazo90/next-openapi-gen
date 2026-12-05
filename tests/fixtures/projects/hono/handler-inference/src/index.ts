import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

import { CreatePostSchema, UpdatePostSchema } from "./schemas/posts";

const app = new Hono();

app.get("/health", (c) => c.text("ok"));

app.get("/posts", () => Response.json([{ id: "post_1", title: "Hello" }]));

app.post("/posts", async (c) => {
  const input = CreatePostSchema.parse(await c.req.json());
  return Response.json({ id: "post_1", ...input }, { status: 201 });
});

app.patch("/posts/:id", async (c) => {
  const input = await UpdatePostSchema.parseAsync(await c.req.json());
  if (!input.title) {
    return c.json({ error: "Nothing to update" }, 400);
  }
  return c.json({ id: c.req.param("id"), ...input });
});

app.get("/posts/:id", (c) => {
  if (!c.req.header("authorization")) {
    throw new HTTPException(401, { message: "Sign in first" });
  }
  if (c.req.param("id") === "missing") {
    return c.notFound();
  }
  return c.json({ id: c.req.param("id"), title: "Hello" });
});

app.get("/posts/:id/latest", (c) => c.redirect("/posts/post_1", 307));

app.delete("/posts/:id", () => new Response(null, { status: 204 }));

export default app;
