import { z } from "zod";

import { AuditSchema } from "../lib/shared";

export const UserSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  audit: AuditSchema,
});
