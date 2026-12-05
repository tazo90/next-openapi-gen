import { z } from "zod";

const isoDate = z.iso.date();

export const providerSchema = z.enum(["xero", "exact"]);

export const syncSchema = z.object({ syncFrom: isoDate.optional() });
