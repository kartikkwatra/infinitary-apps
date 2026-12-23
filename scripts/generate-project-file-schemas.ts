import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as ProjectFiles from "../src/shared/projectFiles.ts";
import { staleGeneratedFile } from "./github-errors.ts";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

/**
 * Writes the JSON Schemas an editor reads for a repository's `.infinitary`
 * files (docs/project-files.md, "The folder"), rendered from the schemas
 * the app parses them with and published by the docs site at
 * `https://docs.getinfinitary.com/schemas/`. With `--check`, which `pnpm check` runs, it
 * writes nothing and fails when a file differs.
 */
const FILES = {
  rule: "docs-site/public/schemas/project-rule.schema.json",
  settings: "docs-site/public/schemas/project-settings.schema.json",
  runbook: "docs-site/public/schemas/project-runbook.schema.json",
  githubRuns: "docs-site/public/schemas/project-github-runs.schema.json",
} as const;
const runner = await openModuleRunner();
try {
  const { projectFileJsonSchemas } = await runner.import<typeof ProjectFiles>(
    join(REPO_ROOT, "src", "shared", "projectFiles.ts"),
  );
  const schemas = projectFileJsonSchemas();
  for (const [kind, file] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
    const rendered = `${JSON.stringify(schemas[kind], null, 2)}\n`;
    const path = join(REPO_ROOT, file);
    if (process.argv.includes("--check")) {
      if (!existsSync(path) || readFileSync(path, "utf8") !== rendered)
        throw staleGeneratedFile(file, "node scripts/generate-project-file-schemas.ts");
    } else {
      writeFileSync(path, rendered);
      console.log(`wrote ${file}`);
    }
  }
} finally {
  await runner.close();
}
