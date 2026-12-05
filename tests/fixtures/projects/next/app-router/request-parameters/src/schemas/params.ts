import { z } from "zod";

export const ItemParams = z.object({
  id: z.string().uuid().describe("Item identifier"),
});

/** Re-exported under the name the route uses. */
export const ItemRouteParams = ItemParams;

export const PageQuery = z.object({
  page: z.coerce.number().int().optional(),
});

export const TextQuery = z.object({
  q: z.string().describe("Search text"),
});

export const SearchQuery = z.intersection(PageQuery, TextQuery);

export const SortQuery = PageQuery.and(z.object({ sort: z.enum(["asc", "desc"]) }));

export const TenantHeaders = z.object({ "x-tenant-id": z.string() });

export const TraceHeaders = z.object({ "x-request-id": z.string().optional() });

export const SearchHeaders = TenantHeaders.and(TraceHeaders);

export const SessionHeaders = z.object({
  authorization: z.string().describe("Bearer token"),
  "x-request-id": z.string().optional(),
});

export const SessionCookies = z.object({
  session: z.string(),
});

export const ReportFilter = z.object({
  from: z.string().date(),
  to: z.string().date().optional(),
});

export const Item = z.object({ id: z.string() });
