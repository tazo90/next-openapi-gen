import { z } from "zod";

export const CreatePostSchema = z.object({
  title: z.string().min(1),
  body: z.string(),
});

export const UpdatePostSchema = z.object({
  title: z.string().min(1).optional(),
});
