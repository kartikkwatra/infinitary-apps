import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationsView } from "../../shared/integrations";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";

/**
 * A person whose MCP server lists about 280 actions found each rule click in
 * Settings -> Integrations froze the app: every action of the view read and
 * parsed the rule files again. A view's reads stay the same, and a click
 * builds one view, the one it pushes, however many actions the server lists.
 */

const RECORDS = ["issue", "project", "comment", "label", "milestone", "sprint", "board", "epic"];

/** A work tracker's tools: per kind of record, list and get read, create, update and delete change. */
function trackerActions(): IntegrationActionSpec[] {
  return RECORDS.flatMap((record) =>
    (["list", "get", "create", "update", "delete"] as const).map((verb) => ({
      name: `${verb}_${record}${verb === "list" ? "s" : ""}`,
      label: `${verb[0]?.toUpperCase()}${verb.slice(1)} ${record}${verb === "list" ? "s" : ""}`,
      effect: verb === "list" || verb === "get" ? ("reads" as const) : ("changes" as const),
      description: `${verb} a ${record} in the tracker's workspace.`,
      input: verb === "list" ? z.strictObject({}) : z.strictObject({ id: z.string() }),
    })),
  );
}

function tracker(signIn = false) {
  const store = new IntegrationSettingsStore(scratchDir("infinitary-rule-reads-"));
  const actions = trackerActions();
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => [
      {
        id: "mcp-tracker",
        name: "Tracker",
        account: "sam",
        health: "ok",
        actions,
        ...(signIn ? { signIn: true as const } : {}),
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "" }),
    ...(signIn ? { signInAgain: async (_id, _handle, commit) => commit(() => {}) } : {}),
  };
  const pushed: IntegrationsView[] = [];
  const service = new IntegrationsService({
    bindings: [binding],
    store,
    push: (view) => pushed.push(view),
  });
  return { store, service, pushed, actions };
}

describe("a Settings view of a connection with many actions", () => {
  it("reads the rule approvals and the places' keeps a fixed number of times, not once per action", () => {
    const { store, service, actions } = tracker();
    service.setRule("mcp-tracker", "create_issue", true);
    const approvals = vi.spyOn(store, "approvals");
    const keeps = vi.spyOn(store, "placeKeeps");
    const groups = vi.spyOn(store, "groupRules");

    const view = service.view();

    expect(view.integrations[0]?.actions).toHaveLength(actions.length);
    expect(
      view.integrations[0]?.actions.filter((a) => a.rule === "allow").map((a) => a.name),
    ).toEqual(["create_issue"]);
    // Each file, the group rules too, is read once to tidy it against the connections listed now, and once to draw every rule.
    expect(approvals).toHaveBeenCalledTimes(2);
    expect(keeps).toHaveBeenCalledTimes(2);
    expect(groups).toHaveBeenCalledTimes(2);
  });

  it("answers a rule click with the one view it pushed", () => {
    const { service, pushed } = tracker();

    const answer = service.setRule("mcp-tracker", "delete_board", true);

    expect(pushed).toHaveLength(1);
    expect(answer).toBe(pushed[0]);
    expect(answer.integrations[0]?.actions.find((a) => a.name === "delete_board")?.rule).toBe(
      "allow",
    );
  });
});

/**
 * INF-14977: a crewmate's integration list and show, and signing a
 * connection in again, did the same per action: each read the rule files
 * once per action, and signing in again wrote both rule files and pushed a
 * whole view once per allowed action.
 */
describe("the crew's reach and signing in again on a connection with many actions", () => {
  it("lists and shows the actions' rules reading the approvals a fixed number of times", async () => {
    const { store, service } = tracker();
    service.setRule("mcp-tracker", "create_issue", true);
    const crew = service.forTask("task-1");
    const approvals = vi.spyOn(store, "approvals");
    const groups = vi.spyOn(store, "groupRules");

    const listed = (await crew.list()).find((entry) => entry.name === "Tracker") as {
      actions: { name: string; rule: string }[];
    };
    // Once to tidy against the connections listed now, and once to draw every rule.
    expect(approvals).toHaveBeenCalledTimes(2);
    expect(groups).toHaveBeenCalledTimes(2);
    approvals.mockClear();
    groups.mockClear();
    const shown = (await crew.show("Tracker")) as { actions: { name: string; rule: string }[] };

    expect(approvals).toHaveBeenCalledTimes(2);
    expect(groups).toHaveBeenCalledTimes(2);
    for (const actions of [listed.actions, shown.actions])
      expect(actions.filter((a) => a.rule === "allow").map((a) => a.name)).toEqual([
        "create_issue",
      ]);
  });

  it("ends Always allow on every action with one write of each rule file and one pushed view", async () => {
    const { store, service, pushed, actions } = tracker(true);
    for (const spec of actions) service.setRule("mcp-tracker", spec.name, true);
    pushed.length = 0;
    // The marks are kept by the connection's reference, the store's one key here.
    const marksBefore = Object.values(store.ruleMarks())[0] ?? {};
    expect(Object.keys(marksBefore)).toHaveLength(40);
    const writes = vi.spyOn(store, "writeApprovals");
    const marks = vi.spyOn(store, "writeRuleMarks");

    const view = await service.signInAgain("mcp-tracker");

    expect(writes).toHaveBeenCalledTimes(1);
    expect(marks).toHaveBeenCalledTimes(1);
    expect(pushed).toHaveLength(1);
    expect(view.integrations[0]?.actions).toHaveLength(40);
    expect(view.integrations[0]?.actions.every((a) => a.rule === "ask")).toBe(true);
    expect(service.view().integrations[0]?.actions.every((a) => a.rule === "ask")).toBe(true);
    // Each action's mark is new, so an Allow for the rest of a task ends on every one (INF-2993).
    const marksAfter = Object.values(store.ruleMarks())[0] ?? {};
    expect(actions.filter((spec) => marksAfter[spec.name] === marksBefore[spec.name])).toEqual([]);
  });

  // docs/integrations.md, "Group rules": signing in again forgets the group rules, as it ends Always allow.
  it("forgets a standing group rule, so a tool the server adds after signing in again asks", async () => {
    const { service, actions } = tracker(true);
    service.setGroupRule("mcp-tracker", "changes", true);
    expect(service.view().integrations[0]?.groupRules).toEqual(["changes"]);

    const view = await service.signInAgain("mcp-tracker");

    expect(view.integrations[0]?.groupRules).toEqual([]);
    expect(view.integrations[0]?.actions.every((a) => a.rule === "ask")).toBe(true);
    actions.push({
      name: "archive_issue",
      label: "Archive issue",
      effect: "changes",
      description: "archive a issue in the tracker's workspace.",
      input: z.strictObject({ id: z.string() }),
    });
    const added = service.view().integrations[0]?.actions.find((a) => a.name === "archive_issue");
    expect(added?.rule).toBe("ask");
  });
});
