import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import type { Reporter, TestCase } from "vitest/node";

type BenchmarkRecord = { name: string; hz: number; mean: number };
type BenchmarkGroup = { fullName: string; benchmarks: BenchmarkRecord[] };
type BenchmarkFile = { filepath: string; groups: BenchmarkGroup[] };

/**
 * Writes benchmark results in the shape of the Vitest 4 `bench --outputJson`
 * report (`files[].groups[].benchmarks[]` with `hz` and `mean` in ms), which
 * the regression scripts and committed baselines read.
 *
 * `mean` holds the median sample time. Vitest 5 runs each benchmark for a fixed
 * time and collects tens of thousands of samples, so the arithmetic mean is
 * dominated by a few GC pauses and swings by 3x between identical runs; the
 * median stays within about 20 %. `hz` is derived from it, as Vitest 4 did.
 *
 * The output path comes from `BENCH_JSON_OUTPUT`; without it nothing is written.
 */
export default class BenchJsonReporter implements Reporter {
  private readonly files = new Map<string, BenchmarkFile>();

  onTestCaseResult(testCase: TestCase): void {
    const benchmarks = testCase.benchmarks();
    if (benchmarks.length === 0) {
      return;
    }

    const relativePath = path.relative(process.cwd(), testCase.module.moduleId);
    const file = this.files.get(relativePath) ?? { filepath: relativePath, groups: [] };
    this.files.set(relativePath, file);

    const suiteName = testCase.parent.type === "suite" ? testCase.parent.fullName : undefined;
    const fullName = suiteName ? `${relativePath} > ${suiteName}` : relativePath;
    let group = file.groups.find((candidate) => candidate.fullName === fullName);
    if (!group) {
      group = { fullName, benchmarks: [] };
      file.groups.push(group);
    }

    for (const benchmark of benchmarks) {
      for (const task of benchmark.tasks) {
        group.benchmarks.push({
          name: task.name,
          hz: 1000 / task.latency.p50,
          mean: task.latency.p50,
        });
      }
    }
  }

  onTestRunEnd(): void {
    const outputFile = process.env.BENCH_JSON_OUTPUT;
    if (!outputFile) {
      return;
    }

    const report = { files: [...this.files.values()] };
    fs.mkdirSync(path.dirname(path.resolve(outputFile)), { recursive: true });
    fs.writeFileSync(path.resolve(outputFile), `${JSON.stringify(report, null, 2)}\n`);
  }
}
