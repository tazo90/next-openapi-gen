import { z } from "zod";

const isoDate = z.iso.date();

export const lockInputSchema = z.object({
  lockDate: isoDate.nullable(),
  until: isoDate.optional(),
  since: isoDate,
});
