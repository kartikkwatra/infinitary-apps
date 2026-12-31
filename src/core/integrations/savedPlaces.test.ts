import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { placeWords } from "@shared/integrations";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { integrationAheadCard } from "../orchestrator/integrationAheadCard";
import { integrationApprovalCard } from "../orchestrator/integrationApprovalCard";
import { IntegrationYeses } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import { jobYeses } from "./insideJob";
import { forgeScope } from "./scopes";
import { IntegrationSettingsStore } from "./store";

/**
 * Yeses saved before place facts were any kind's (the plan for one consent
 * model, part 1, carrying out the captain's INF-8231 gap 4 pick): a place in
 * place-approvals.json, a task's integrationAllowances and its writeAsks keep
 * the field `forge` with its four sizes. Each record below is in the shape
 * a build before the change wrote, and reads as it did then; a yes this
 * build saves keeps that shape, so an older build reads it too.
 */

/** A task's Allow for this task on adds and changes in one repository, as the task's delivery facts saved it. */
const SAVED_CHANGES: IntegrationAllowance = {
  connection: "c-6b1f0c52-3c55-4a3e-9d2b-0f0d1f6a2b11",
  action: "write",
  signature: "sig",
  scope: "changes /repos/octo/meterlab",
  words: "adds and changes in octo/meterlab",
  forge: { size: "changes", project: "octo/meterlab", path: "contents/a.csv", removes: false },
  mark: "",
  at: 1_765_900_000_000,
  card: "integration-ask-1",
  ask: "1",
  reason: "Publish the meter readings the task asks for.",
};

const SAVED_REMOVALS: IntegrationAllowance = {
  ...SAVED_CHANGES,
  scope: "removals /repos/octo/meterlab",
  words: "removals in octo/meterlab",
  forge: { size: "removals", project: "octo/meterlab", path: "contents/a.csv", removes: true },
};

/** A crewmate's kept ask to change a repository's own settings, as its task's writeAsks saved it. */
const SAVED_PROJECT_ASK: IntegrationAsk = {
  id: "2",
  kind: "integration",
  integration: "github",
  connection: SAVED_CHANGES.connection,
  place: "GitHub",
  action: "write",
  label: "Write",
  description: "Make a change through the GitHub REST API.",
  effect: "changes",
  reason: "Turn on issues for the meter repository.",
  signature: "sig",
  input: '{"method":"PATCH","path":"/repos/octo/meterlab","body":"{}"}',
  scope: {
    key: "project PATCH /repos/octo/meterlab",
    words: "PATCH requests to octo/meterlab itself",
    forge: { size: "project", project: "octo/meterlab", path: "", removes: false },
  },
  always: "none",
  at: 1_765_900_000_000,
};

const TASK = { id: "task-1", title: "Publish the meter readings" };

describe("yeses saved with forge place facts read as before", () => {
  it("screens against a saved task yes on adds and changes, never one on removals", () => {
    expect(jobYeses([SAVED_CHANGES, SAVED_REMOVALS])).toEqual([SAVED_CHANGES]);
  });

  it("names a saved yes's place in Settings by its project", () => {
    expect(placeWords(SAVED_CHANGES)).toBe("Any add or change in octo/meterlab");
    expect(placeWords(SAVED_REMOVALS)).toBe("Any removal in octo/meterlab");
  });

  it("draws a saved ask to change the repository itself as a change to the project's own settings", () => {
    const card = integrationApprovalCard(SAVED_PROJECT_ASK, TASK);
    expect(card.title).toBe("Let “Publish the meter…” change octo/meterlab on GitHub?");
    expect(card.body).toContain('<span class="inf-mono">octo/meterlab</span>');
    expect(card.body).toContain("Change the project’s own settings");
    expect(card.body).toContain("The same kind of request to the project itself");
    expect(card.actions?.map((action) => action.id)).toEqual(["deny", "once", "task"]);
    expect(integrationAheadCard([SAVED_PROJECT_ASK], TASK).body).toContain(
      'Change the project’s own settings <span class="inf-mono">octo/meterlab</span>',
    );
  });

  it("reads a place-approvals.json written before the change, and keeps a new place in the same shape", () => {
    const dir = scratchDir("infinitary-saved-places-");
    const saved = {
      [SAVED_CHANGES.connection]: {
        write: [
          {
            scope: "changes /repos/octo/meterlab",
            words: "adds and changes in octo/meterlab",
            forge: {
              size: "changes",
              project: "octo/meterlab",
              path: "contents/a.csv",
              removes: false,
            },
            signature: "sig",
            mark: "",
            at: 1_765_900_000_000,
            card: "integration-ask-1",
          },
        ],
      },
    };
    writeFileSync(join(dir, "place-approvals.json"), JSON.stringify(saved));
    const store = new IntegrationSettingsStore(dir);
    expect(store.places()).toEqual(saved);

    const spec = { name: "write", effect: "changes", scope: forgeScope("github") };
    const scope = forgeScope("github")({
      method: "POST",
      path: "/repos/octo/other/issues",
      body: "{}",
    });
    const yeses = new IntegrationYeses(store, undefined, () => 1_765_900_000_001);
    expect(
      yeses.keepPlace("c-1", spec as unknown as IntegrationActionSpec, scope, "integration-ask-3"),
    ).toBe(true);
    const written = JSON.parse(readFileSync(join(dir, "place-approvals.json"), "utf8"));
    expect(written["c-1"].write[0].forge).toEqual({
      size: "changes",
      project: "octo/other",
      path: "issues",
      removes: false,
    });
    expect(written["c-1"].write[0]).not.toHaveProperty("place");
    expect(written["c-1"].write[0]).not.toHaveProperty("screen");
  });
});
