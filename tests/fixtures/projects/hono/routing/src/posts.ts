import { Hono } from "hono";

export const posts = new Hono()
  /** List posts. */
  .get("/", (c) => c.json([]))
  /** Load a post. */
  .get("/:postId", (c) => c.json({ id: c.req.param("postId") }));
