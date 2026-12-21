import { z } from "zod";

export const CreatePost = z.object({
  title: z.string().min(1),
  draft: z.boolean().optional(),
});

export const UpdatePost = z.object({
  title: z.string().min(1).optional(),
});

export const ListPostsQuery = z.object({
  q: z.string().optional(),
  limit: z.coerce.number().int().optional(),
});

export const PostParams = z.object({
  postId: z.string().uuid(),
});

export const TenantHeaders = z.object({
  "x-tenant-id": z.string(),
});

export const UploadForm = z.object({
  name: z.string(),
});
