import { Hono } from "hono";

import { posts } from "./posts";

type Variables = { tenant: string };

/** Shared API application. */
export const app = new Hono<{ Variables: Variables }>().basePath("/api");

/** Report the current tenant. */
app.get("/tenant", (c) => {
  // Context, Map and Headers receivers are not routers.
  const tenant = c.get("tenant");
  const cache = new Map<string, number>();
  cache.delete("tenant");
  c.req.raw.headers.get("x-tenant");
  return c.json({ tenant });
});

const admin = new Hono();

/** Admin statistics. */
admin.get("/stats", (c) => c.json({ users: 1 }));

app.route("/admin", admin);
app.route("/posts", posts);

const v1 = new Hono()
  .basePath("/v1")
  /** Ping the v1 API. */
  .get("/ping", (c) => c.text("pong"));

app.route("/", v1);

/** Chained application, one comment for the whole chain. */
const chained = new Hono()
  .get("/items", (c) => c.json([]))
  .route("/mounted", admin)
  .get("/items/:itemId/notes", (c) => c.json([]))
  .post("/items/:itemId/archive", (c) => c.json({ ok: true }));

app.route("/chained", chained);

/** Any method. */
app.all("/any", (c) => c.text("any"));

/** Preflight. */
app.options("/preflight", (c) => c.body(null, 204));

/** Head check. */
app.head("/head", (c) => c.body(null));

/** Multi route. */
app.on(["GET", "POST"], ["/multi-a", "/multi-b"], (c) => c.text("multi"));

/** Template literal path. */
app.get(`/template`, (c) => c.text("template"));

/** Wildcard path. */
app.get("/files/*", (c) => c.text("file"));

/** Regex-constrained path. */
app.get("/regex/:id{[0-9]+}", (c) => c.text(c.req.param("id")));

/** Optional parameter. */
app.get("/optional/:slug?", (c) => c.text("optional"));

/** Several parameters in one segment. */
app.get("/repos/:org-:repo", (c) => c.text("repo"));

export default app;
