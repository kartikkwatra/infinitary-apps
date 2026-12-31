import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

afterEach(() => vi.unstubAllEnvs());

const started = vi.hoisted(() => ({ gits: 0 }));
vi.mock("./gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gitProcess")>();
  return {
    ...real,
    runGitProcess: (...asked: Parameters<typeof real.runGitProcess>) => {
      started.gits += 1;
      return real.runGitProcess(...asked);
    },
  };
});

it("counts only the net edits above the batch version the offered change rebuilt on (INF-8062 finding 3)", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string) => {
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["switch", "-c", "infinitary-batch/exports"]);
  writeFileSync(join(repo, "dates.csv"), "month,total\nNovember,47\n");
  const earlierBatch = await commit("feat(export): add month totals");
  writeFileSync(join(repo, "export.yml"), "format: csv\ndecimal: point\n");
  const batch = await commit("feat(export): describe the export format");
  await git(repo, ["switch", "-c", "inf/dates-export"]);
  writeFileSync(join(repo, "dates.csv"), "month,total\nNovember,47\nDecember,51\n");
  const approvedPart = await commit("feat(export): add December totals");
  writeFileSync(join(repo, "export.yml"), "format: csv\ndecimal: comma\n");
  const offered = await commit("fix(export): use comma decimals");

  await git(repo, ["switch", "infinitary-batch/exports"]);
  writeFileSync(join(repo, "legend.csv"), "month,label\nNovember,Nov\nDecember,Dec\n");
  const laterBatch = await commit("feat(export): add a month legend");

  expect(
    await workspace.changeLines(repo, offered, undefined, undefined, [
      laterBatch,
      earlierBatch,
      batch,
    ]),
  ).toEqual({ base: batch, added: 2, deleted: 1 });

  expect(await workspace.changeLines(repo, offered, approvedPart, undefined, [batch])).toEqual({
    base: approvedPart,
    added: 1,
    deleted: 1,
  });
});

it("counts lines in files .gitattributes marks generated apart from the written ones (INF-10718 finding 5)", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string) => {
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  writeFileSync(join(repo, ".gitattributes"), "locales/*.strings linguist-generated\n");
  writeFileSync(join(repo, "greeting.ts"), 'export const hello = "Hello";\n');
  writeFileSync(join(repo, "old name.strings"), '"hello" = "Hello";\n"bye" = "Bye";\n');
  await commit("feat(words): greet in English");
  const base = await git(repo, ["rev-parse", "HEAD"]);

  await git(repo, ["switch", "-c", "inf/greet-in-french"]);
  writeFileSync(
    join(repo, "greeting.ts"),
    'export const hello = "Hello";\nexport const bonjour = "Bonjour";\n',
  );
  // The change itself marks the folder it regenerates.
  writeFileSync(
    join(repo, ".gitattributes"),
    "locales/*.strings linguist-generated\nlocales/** linguist-generated\n",
  );
  const { mkdirSync, renameSync } = await import("node:fs");
  mkdirSync(join(repo, "locales"));
  writeFileSync(join(repo, "locales", "fr.strings"), '"hello" = "Bonjour";\n"bye" = "Salut";\n');
  // A generated file moved under a name with a space keeps its own path.
  renameSync(join(repo, "old name.strings"), join(repo, "locales", "en strings.strings"));
  const offered = await commit("feat(words): greet in French");

  expect(await workspace.changeLines(repo, offered)).toEqual({
    base,
    added: 2,
    deleted: 0,
    generated: { added: 2, deleted: 0 },
  });
});

// INF-12199: a review's brief names the commit its change is read from, and a brief whose words
// changed is served again, so a later read of the same version must name the same commit.
it("counts from the same commit at a later time, on a version that carried the change's earlier version", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string, file: string, text: string) => {
    writeFileSync(join(repo, file), text);
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["switch", "-c", "infinitary-batch/exports"]);
  await commit("feat(export): add month totals", "dates.csv", "month,total\n");
  const batch = await commit("feat(export): add a legend", "legend.csv", "month,label\n");
  await git(repo, ["switch", "-c", "inf/legend"]);
  const offered = await commit("fix(export): name the unit", "unit.csv", "unit\nkWh\n");
  const counted = async (at: string) => {
    vi.stubEnv("GIT_AUTHOR_DATE", at);
    vi.stubEnv("GIT_COMMITTER_DATE", at);
    return workspace.changeLines(
      repo,
      offered,
      undefined,
      undefined,
      [batch],
      [{ version: batch, changes: 2, places: [1] }],
    );
  };
  const first = await counted("2026-12-01T09:00:00Z");
  // The legend, which the change's earlier version added, and the unit file.
  expect(first).toMatchObject({ added: 3, deleted: 0 });
  expect(await counted("2026-12-02T09:00:00Z")).toEqual(first);
});

// INF-24244's approved plan: the count reached the merge card after the person had opened it,
// since it asked git about each recorded batch version by itself and a project records hundreds.
it("starts about as many gits for a count among 40 recorded batch versions as for one", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const main = await git(repo, ["rev-parse", "HEAD"]);
  const versions: string[] = [];
  for (let version = 1; version <= 40; version++)
    versions.push(
      await git(repo, ["commit-tree", `${main}^{tree}`, "-p", main, "-m", `batch ${version}`]),
    );
  const under = versions[7] as string;
  await git(repo, ["switch", "-c", "inf/dates-export", under]);
  writeFileSync(join(repo, "dates.csv"), "month,total\nNovember,47\n");
  await git(repo, ["add", "--all"]);
  await git(repo, ["commit", "-m", "feat(export): add month totals"]);
  const offered = await git(repo, ["rev-parse", "HEAD"]);
  const count = async (bases: string[]) => {
    started.gits = 0;
    const lines = await workspace.changeLines(repo, offered, undefined, undefined, bases);
    return { lines, gits: started.gits };
  };

  const one = await count([under]);
  // Another computer built this one, so its commit is not in this clone.
  const missing = "9d41c7e2b80f5a6634de1f0b7c25a98e3f6012bd";
  const many = await count([missing, ...versions]);
  expect(one.lines).toEqual({ base: under, added: 2, deleted: 0 });
  expect(many.lines).toEqual(one.lines);
  expect(many.gits).toBeLessThanOrEqual(one.gits + 2);
}, 15_000);
