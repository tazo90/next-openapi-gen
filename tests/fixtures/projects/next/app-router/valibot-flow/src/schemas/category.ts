import * as v from "valibot";

type Category = {
  slug: string;
  name: string;
  children: Category[];
};

export const CategorySchema: v.GenericSchema<Category> = v.object({
  slug: v.pipe(v.string(), v.slug()),
  name: v.string(),
  children: v.array(v.lazy(() => CategorySchema)),
});

export const CategoryTreeSchema = v.object({
  roots: v.array(CategorySchema),
});
