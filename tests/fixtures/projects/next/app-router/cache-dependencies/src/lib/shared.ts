import { z } from "zod";

export const AuditSchema = z.object({
  createdBy: z.string(),
  createdAt: z.string().datetime(),
});
