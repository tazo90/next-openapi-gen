import { test, type BenchFn, type BenchRunOptions } from "vitest";

/**
 * Registers one benchmark as its own test, so `describe > name` keys stay the
 * same as with the Vitest 4 `bench(name, fn, options)` API.
 */
export function defineBench(name: string, fn: BenchFn, options?: BenchRunOptions): void {
  test(name, async ({ bench }) => {
    await bench(name, fn).run(options);
  });
}
