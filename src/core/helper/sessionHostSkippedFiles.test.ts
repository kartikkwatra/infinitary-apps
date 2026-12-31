import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SkippedProjectFile } from "@shared/skippedProjectFiles";
import { placedStateSchema } from "@shared/work";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { scriptedClaudeWorld } from "../../../tests/helpers/scriptedClaudeContract";
import {
  api,
  model,
  placed,
  sessionHostHooks,
  TASK,
} from "../../../tests/helpers/sessionHostWorld";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { PlacedSession, type PlacedSessionLink } from "../placed/placedSession";
import { STAGED_FOLDER } from "../session/stagingFolders";
import { PlacedTasks } from "./placedTasks";

/**
 * A conversation on a computer that runs work reads the working copy there,
 * so that computer says what it left out and the home tells the person
 * (`project-files-skipped.md`; docs/delivery-rigor.md, "Why instruction
 * first").
 */

sessionHostHooks();

describe("a conversation on a computer that runs work whose project links AGENTS.md outside", () => {
  it("opens without that file and says so in its state", async () => {
    const at = await placed();
    const shared = scratchDir("infinitary-shared-rules-");
    writeFileSync(join(shared, "rules.md"), "Kept somewhere else.\n");
    const { work } = new PlacedTasks(at.dataDir).ensure(TASK);
    symlinkSync(join(shared, "rules.md"), join(work, "AGENTS.md"));
    const { state } = await at.order("inf:session:open", [
      { orderId: `open:${TASK}:1`, task: TASK, spec: at.spec },
    ]);
    expect(state?.skippedProjectFiles).toEqual([{ path: "AGENTS.md", why: "outside" }]);
    model([{ text: "Done." }]);
    await at.order("inf:session:prompt", [{ orderId: "go:1", task: TASK, text: "Go." }]);
    await at.ended(1);
    expect(JSON.stringify(api.requests.at(-1)?.body)).not.toContain("Kept somewhere else.");
  });

  it("is heard by the home once for each list, however many states carry it", () => {
    const heard: (readonly SkippedProjectFile[])[] = [];
    const link = {
      task: TASK,
      backend: "claude",
      recordDir: "/tmp/t-1",
      projectFilesSkipped: (files) => heard.push(files),
    } as Partial<PlacedSessionLink> as PlacedSessionLink;
    const files: SkippedProjectFile[] = [{ path: "AGENTS.md", why: "outside" }];
    const later: SkippedProjectFile[] = [...files, { path: ".claude/skills/polish", why: "held" }];
    const state = (skippedProjectFiles: SkippedProjectFile[]) =>
      placedStateSchema.parse({
        sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
        backend: "claude",
        controlProfile: CLAUDE_CONTROL_PROFILE,
        streaming: false,
        skippedProjectFiles,
      });
    const session = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, state(files));
    session.reopened(state(files));
    session.reopened(state(later));
    session.reopened(state(later));
    expect(heard).toEqual([files, later]);
  });
});

describe("a Claude conversation on a computer that runs work that cannot write its runbook skills", () => {
  const SKILL = {
    name: "careful-change",
    files: {
      "SKILL.md": Buffer.from("---\nname: careful-change\n---\nBe careful.\n").toString("base64"),
    },
  };

  it("goes on without them and says why in its state", async () => {
    const claude = await scriptedClaudeWorld();
    const at = await placed({ claude });
    try {
      const tasks = new PlacedTasks(at.dataDir);
      tasks.ensure(TASK);
      // A file where the staging folder goes, which every runner refuses, root included.
      const { sessions } = tasks.folders(TASK);
      mkdirSync(sessions, { recursive: true });
      writeFileSync(join(sessions, STAGED_FOLDER), "");
      await at.order("inf:session:open", [
        {
          orderId: `open:${TASK}:1`,
          task: TASK,
          spec: {
            ...at.spec,
            binding: { backend: "claude" },
            model: claude.model,
            runbookSkills: [SKILL],
          },
        },
      ]);
      await at.order("inf:session:prompt", [{ orderId: "go:1", task: TASK, text: "Go." }]);
      await expect
        .poll(
          async () =>
            (await at.order("inf:session:roster", [])).tasks.find((each) => each.task === TASK)
              ?.state?.runbookSkillsUnstaged,
          { timeout: 5_000 },
        )
        .toMatch(/ENOTDIR|EEXIST|ENOENT/);
    } finally {
      if (!claude.released()) claude.endClient();
    }
  });

  it("is heard by the home once for each reason, however many states carry it", () => {
    const heard: string[] = [];
    const link = {
      task: TASK,
      backend: "claude",
      recordDir: "/tmp/t-1",
      runbookSkillsUnstaged: (reason) => heard.push(reason),
    } as Partial<PlacedSessionLink> as PlacedSessionLink;
    const state = (runbookSkillsUnstaged?: string) =>
      placedStateSchema.parse({
        sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
        backend: "claude",
        controlProfile: CLAUDE_CONTROL_PROFILE,
        streaming: false,
        ...(runbookSkillsUnstaged ? { runbookSkillsUnstaged } : {}),
      });
    const full = "Error: ENOSPC: no space left on device";
    const owned = "Error: EACCES: permission denied";
    const session = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, state());
    session.reopened(state(full));
    session.reopened(state(full));
    session.reopened(state(owned));
    session.reopened(state(owned));
    expect(heard).toEqual([full, owned]);
  });
});
