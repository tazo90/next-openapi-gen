import { z } from "zod";

// Used only as a request body.
export const CreateTaskBodySchema = z.object({
  title: z.string(),
  status: z.enum(["open", "done"]).default("open"),
  tags: z.array(z.string()).default([]),
  priority: z.number().prefault(1),
});

// Used only as a response.
export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(["open", "done"]).default("open"),
  archived: z.boolean().optional().default(false),
});
