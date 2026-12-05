import express from "express";

import { CreatePostSchema } from "./schemas/posts";

const app = express();

app.get("/health", (_req, res) => {
  res.send("ok");
});

app.post("/posts", (req, res) => {
  const input = CreatePostSchema.parse(req.body);
  res.status(201).json({ id: "post_1", ...input });
});

app.get("/posts/:id", (req, res) => {
  if (req.params.id === "missing") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json({ id: req.params.id, title: "Hello" });
});

app.get("/posts/:id/latest", (_req, res) => {
  res.redirect(301, "/posts/post_1");
});

app.delete("/posts/:id", (_req, res) => {
  res.sendStatus(204);
});

export default app;
