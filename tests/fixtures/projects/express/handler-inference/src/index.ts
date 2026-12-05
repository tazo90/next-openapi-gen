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

app.delete("/posts/:id", (_req, res) => {
  res.sendStatus(204);
});

export default app;
