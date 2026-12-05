import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { validator } from "hono/validator";

import {
  CreatePost,
  ListPostsQuery,
  PostParams,
  TenantHeaders,
  UpdatePost,
  UploadForm,
} from "./schemas";

const app = new Hono();

/** Create a post. */
app.post("/posts", zValidator("json", CreatePost), (c) => {
  const post = c.req.valid("json");
  return c.json(post, 201);
});

/** List posts. */
app.get(
  "/posts",
  zValidator("query", ListPostsQuery),
  zValidator("header", TenantHeaders),
  (c) => c.json({ query: c.req.valid("query") }),
);

/** Update a post. */
app.patch(
  "/posts/:postId",
  zValidator("param", PostParams),
  validator("json", (value) => UpdatePost.parse(value)),
  (c) => c.json({ id: c.req.valid("param").postId }),
);

/** Upload a file. */
app.post("/uploads", zValidator("form", UploadForm), (c) => c.json({ ok: true }));

/**
 * Explicit annotations win over validators.
 * @body UpdatePost
 */
app.put("/posts/:postId", zValidator("json", CreatePost), (c) => c.json({ ok: true }));

export default app;
