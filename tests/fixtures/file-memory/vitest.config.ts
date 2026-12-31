import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

class ByName extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
}

// Runs of their own for tests/file-memory.test.ts: one worker runs every file in name order, as
// a shared worker of the in-memory cohorts does, under the share the test names.
export default defineConfig({
  test: {
    root: __dirname,
    include: ["*.fixture.ts"],
    setupFiles: ["./share.ts"],
    pool: "forks",
    isolate: false,
    maxWorkers: 1,
    reporters: ["json"],
    sequence: { sequencer: ByName },
  },
});
