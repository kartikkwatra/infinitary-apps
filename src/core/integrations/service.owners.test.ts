import { join } from "node:path";
import type { IntegrationKind } from "@shared/integrations";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import { actionWatchEvent } from "./answerWatch";
import {
  type IntegrationActionSpec,
  type IntegrationBinding,
  type IntegrationCaller,
  type IntegrationConnection,
  type IntegrationEventSpec,
  PlaceError,
} from "./binding";
import type { IntegrationsServiceOptions } from "./serviceTypes";

/**
 * INF-23520: the service keeps a call's reach, the roster, events, additions and edits in owners
 * behind its methods (docs/integrations.md, "The record"), split out with no behavior lost. Each
 * case is what the service answered before the split.
 */

const MATE: IntegrationCaller = { kind: "firstmate" };
const CREW: IntegrationCaller = { kind: "task", taskId: "task-1" };

const ACTIONS: IntegrationActionSpec[] = [
  {
    name: "list_notes",
    label: "List notes",
    effect: "reads",
    description: "Lists every note with its number.",
    offers: "Shelves: home, work.",
    input: z.strictObject({}),
    schema: { type: "object", properties: {} },
    mcpTool: "list_notes",
  },
  {
    name: "add_note",
    label: "Add a note",
    effect: "changes",
    description: "Adds a note to the end of the list.",
    input: z.strictObject({ text: z.string() }),
    mcpTool: "add_note",
  },
  {
    name: "export_notes",
    label: "Export the notes",
    effect: "reads",
    description: "Saves every note as one file.",
    input: z.strictObject({}),
    delivers: "file",
  },
  {
    name: "sync_notes",
    label: "Sync the notes",
    effect: "changes",
    description: "Syncs the notes with their other copies.",
    input: z.strictObject({}),
    unavailable: "This sign-in did not grant Sync.",
  },
];
const NOTE_ADDED: IntegrationEventSpec = {
  name: "note_added",
  label: "A note is added",
  description: "Each new note, by its first line.",
  every: 5,
  shared: true,
  atOnce: true,
  filters: [{ name: "shelf", label: "Shelf" }],
  checkFilter: (filter) => (filter?.shelf === "attic" ? "There is no attic shelf." : undefined),
};

const COMMAND = ["npx", "-y", "studio-notes-mcp"];

/** One MCP server's connection, changed in place as its place would change it. */
function open(
  change: Partial<IntegrationConnection> = {},
  options: Partial<IntegrationsServiceOptions> = {},
  bound: Partial<IntegrationBinding> = {},
) {
  const watch = actionWatchEvent(ACTIONS, { every: 1 });
  const connection: IntegrationConnection = {
    id: "mcp-notes",
    name: "Notes",
    account: "sam@example.com",
    health: "ok",
    actions: ACTIONS,
    events: [NOTE_ADDED, ...(watch ? [watch] : [])],
    mcpServer: { command: COMMAND },
    ...change,
  };
  const connections = [connection];
  const store = new IntegrationSettingsStore(join(scratchDir("fm-service-owners-"), "saved"));
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => connections,
    check: async () => {},
    remove: () => {},
    call: vi.fn(async () => ({ text: "1. Call the dentist" })),
    look: vi.fn(async () => ({ cursor: "7", items: [{ id: "7", summary: "Call the dentist" }] })),
    ...bound,
  };
  const service = new IntegrationsService({ bindings: [binding], store, ...options });
  const ref = () => store.connections()["mcp-notes"]?.ref;
  return { service, store, binding, connection, connections, ref };
}

describe("what an agent reads of a connection", () => {
  it("names it whole in the list and one integration shown", () => {
    const { service, ref } = open({ about: "A note's number is its id." });
    service.configure("mcp-notes", { actions: { add_note: false }, paused: true });
    const facts = {
      id: "mcp-notes",
      connection: ref(),
      kind: "mcp",
      account: "sam@example.com",
      health: "ok",
      paused: true,
    };
    expect(service.roster()[0]).toEqual({
      ...facts,
      name: "Notes",
      actions: [
        { name: "list_notes", rule: "ask" },
        { name: "add_note", rule: "never", required: ["text"] },
        { name: "export_notes", rule: "ask" },
        { name: "sync_notes", rule: "ask" },
      ],
      events: ["note_added", "answer_changed"],
    });
    const shown = service.show("notes") as Record<string, unknown> & {
      actions: unknown[];
      events: unknown[];
    };
    const { actions, events, ...rest } = shown;
    expect(rest).toEqual({ ...facts, integration: "Notes", about: "A note's number is its id." });
    expect(actions.slice(0, 2)).toEqual([
      {
        name: "list_notes",
        effect: "reads",
        rule: "ask",
        description: "Lists every note with its number. Shelves: home, work.",
        input: { type: "object", properties: {} },
      },
      {
        name: "add_note",
        effect: "changes",
        rule: "never",
        description: "Adds a note to the end of the list.",
        input: expect.objectContaining({ required: ["text"] }),
      },
    ]);
    expect(events[0]).toMatchObject({
      name: "note_added",
      listen: expect.stringContaining('on_event "mcp-notes/note_added"'),
    });
  });

  it("leaves out every fact a plain connection does not have", () => {
    const { service, ref } = open({ account: null, events: undefined, actions: [] });
    const [listed] = service.roster();
    const facts = { id: "mcp-notes", connection: ref(), kind: "mcp", health: "ok", actions: [] };
    expect(listed).toEqual({ ...facts, name: "Notes" });
    expect(service.show("Notes")).toEqual({ ...facts, integration: "Notes" });
    expect(service.rosterLine()).toBe("Notes");
  });

  it("shows the app's own events as a connection nobody set up", () => {
    const { service } = open();
    expect(service.roster()[1]).toEqual({
      id: "tasks",
      name: "Tasks",
      kind: "app",
      events: ["task_closed", "task_tagged"],
    });
    expect(service.show("Tasks")).toMatchObject({
      integration: "Tasks",
      id: "tasks",
      kind: "app",
      about: "The app's own events: always there, with nothing to connect and no actions.",
      actions: [],
      events: [
        { name: "task_closed", listen: expect.stringContaining('on_event "tasks/task_closed"') },
        { name: "task_tagged" },
      ],
    });
  });

  it("marks a tool the administrator denies, in the list and shown", () => {
    const deniedMcpTools = [JSON.stringify({ serverCommand: COMMAND, tools: ["add_note"] })];
    const { service } = open(
      {},
      { mcpPolicy: () => ({ allowedMcpServers: null, deniedMcpTools }) },
    );
    const denied = "denied by the administrator's policy; a call is refused";
    const marks = (read: unknown) =>
      (read as { actions: { name: string; denied?: string }[] }).actions.flatMap((action) =>
        action.denied ? [[action.name, action.denied]] : [],
      );
    expect(marks(service.roster()[0])).toEqual([["add_note", denied]]);
    expect(marks(service.show("Notes"))).toEqual([["add_note", denied]]);
  });

  it("gives the first mate one line of names, each with what it must know", () => {
    const { service, connections, connection, store } = open({ health: "needs_reauth" });
    service.configure("mcp-notes", { paused: true });
    expect(service.rosterLine()).toBe(
      "Notes (signed in as sam@example.com, paused, needs a sign-in again)",
    );
    service.configure("mcp-notes", { paused: false });
    Object.assign(connection, { health: "ok", service: { key: "notes.example.com" } });
    connections.push({ ...connection, id: "mcp-studio", name: "Studio", account: null });
    const line = service.rosterLine() ?? "";
    const refs = store.connections();
    expect(line).toContain(
      `Notes (signed in as sam@example.com, connection ${refs["mcp-notes"]?.ref}); Studio (connection ${refs["mcp-studio"]?.ref}). `,
    );
    const several = line.slice(line.indexOf("). ") + 3);
    expect(service.roster()[1]).toMatchObject({ name: "Studio", several });
    expect(service.show("Studio")).toMatchObject({ several });
    connections.length = 0;
    expect(service.rosterLine()).toBeUndefined();
  });

  it("says which connection was renamed to keep two apart, and which place asks itself", () => {
    const { service, connections, connection } = open(
      { account: null },
      {},
      { asksItself: { name: "Studio", effects: ["changes"] } },
    );
    connections.push({ ...connection, id: "mcp-studio", service: { key: "studio.example.com" } });
    const renamed = { from: "Notes", for: "Notes" };
    const asks = expect.stringMatching(/^Studio asks the captain itself before/);
    expect(service.roster().slice(0, 2)).toEqual([
      expect.not.objectContaining({ renamed }),
      expect.objectContaining({ name: "Notes (mcp-studio)", renamed, asks }),
    ]);
    expect(service.show("mcp-studio")).toMatchObject({
      integration: "Notes (mcp-studio)",
      renamed,
      asks,
    });
    expect(service.rosterLine()).toBe(
      "Notes; Notes (mcp-studio) (Renamed from “Notes” to keep it distinct from your Notes connection.)",
    );
  });

  it("refuses to show a caller what Use on keeps from it", () => {
    const { service } = open({}, { projectOf: () => "studio" });
    service.configure("mcp-notes", { useOn: ["garden"] });
    expect(service.show("Notes", CREW)).toMatchObject({
      text: expect.stringContaining("Notes's Use on leaves out this task's project"),
      refused: "refused",
    });
    expect(service.show("Notes")).toMatchObject({ integration: "Notes" });
    expect(service.rosterLine()).toMatch(
      /^Notes \(signed in as sam@example.com, limited by Use on\)\. /,
    );
  });
});

describe("what stops a call before any rule is read", () => {
  type Opened = ReturnType<typeof open>;
  const paused = "Notes is paused. The captain resumes it in Settings → Integrations.";
  const changed = "The connection changed while saving. Open it again and retry.";
  const outside =
    "Not run: Notes's Use on lists only some projects, and work tied to no project, such as the first mate's own chat or a task with no project, reaches only connections on All projects. The captain changes Use on in Settings → Integrations.";
  const file = "Not run: Notes's export_notes";
  const cases: {
    when: string;
    caller?: IntegrationCaller;
    action?: string;
    input?: unknown;
    options?: Partial<IntegrationsServiceOptions>;
    before?: (at: Opened) => void;
    /** What happens to the connection as its place gets ready for the call. */
    during?: (at: Opened) => void;
    text: string;
    refused?: "invalid";
    /** Refused before its place is started for the call. */
    unstarted?: true;
  }[] = [
    {
      when: "it is paused",
      before: ({ service }) => service.configure("mcp-notes", { paused: true }),
      text: paused,
      unstarted: true,
    },
    {
      when: "its Use on leaves the caller out",
      before: ({ service }) => service.configure("mcp-notes", { useOn: ["garden"] }),
      text: outside,
      unstarted: true,
    },
    {
      when: "it is paused as its place gets ready",
      during: ({ service }) => service.configure("mcp-notes", { paused: true }),
      text: paused,
    },
    {
      when: "it is removed as its place gets ready",
      during: ({ connections }) => connections.pop(),
      text: 'No integration named "Notes": nothing is connected. The captain connects one in Settings → Integrations.',
      refused: "invalid",
    },
    {
      when: "it answers for another account as its place gets ready",
      during: ({ connection }) => {
        connection.account = "alex@example.com";
      },
      text: changed,
    },
    {
      when: "its Use on leaves the caller out as its place gets ready",
      during: ({ service }) => service.configure("mcp-notes", { useOn: ["garden"] }),
      text: outside,
    },
    {
      when: "its place does not start",
      during: () => {
        throw new Error("npx is not installed");
      },
      text: "Error: npx is not installed",
    },
    {
      when: "it has no such action",
      action: "drop_notes",
      text: 'Notes has no action "drop_notes". Its actions: list_notes, add_note, export_notes, sync_notes.',
      refused: "invalid",
    },
    {
      when: "the action is off",
      action: "add_note",
      before: ({ service }) => service.configure("mcp-notes", { actions: { add_note: false } }),
      text: "Notes's action add_note is off. The captain turns it on in Settings → Integrations.",
    },
    {
      when: "the sign-in cannot reach the action",
      action: "sync_notes",
      text: "This sign-in did not grant Sync.",
    },
    {
      when: "the administrator does not allow its server",
      options: { mcpPolicy: () => ({ allowedMcpServers: [[]], deniedMcpTools: [] }) },
      text: "Notes is blocked by the administrator's policy, which does not allow this MCP server, so nothing was sent. The captain can remove it in Settings → Integrations.",
      unstarted: true,
    },
    {
      when: "the administrator denies its tool",
      options: {
        mcpPolicy: () => ({
          allowedMcpServers: null,
          deniedMcpTools: [JSON.stringify({ serverCommand: COMMAND, tools: ["list_notes"] })],
        }),
      },
      text: "Notes's tool list_notes is denied by the administrator's policy, so nothing was sent. Its other tools still run.",
    },
    {
      when: "the first mate asks for a file",
      action: "export_notes",
      text: `${file} saves a file into a task's hand-over folder, so only a crewmate can call it. Start a crewmate whose brief names the call and its reason.`,
    },
    {
      when: "a crewmate asks for a file where none are saved",
      caller: CREW,
      action: "export_notes",
      text: `${file} cannot save files here.`,
    },
    {
      when: "a crewmate's computer cannot take a file",
      caller: CREW,
      action: "export_notes",
      options: {
        files: {
          refusal: (taskId) => `${taskId}'s computer needs an update first.`,
          save: async () => ({ file: "", path: "" }),
        },
      },
      text: "Not run: task-1's computer needs an update first.",
    },
  ];

  it.each(cases)("refuses it when $when", async (one) => {
    const prepare = vi.fn(async () => {});
    const at = open({}, one.options, { prepare });
    one.before?.(at);
    prepare.mockImplementation(async () => one.during?.(at));
    const answer = await at.service.call(
      one.caller ?? MATE,
      "Notes",
      one.action ?? "list_notes",
      one.input,
    );
    expect(answer).toEqual({ text: one.text, refused: one.refused ?? "refused" });
    expect(prepare).toHaveBeenCalledTimes(one.unstarted ? 0 : 1);
    expect(at.binding.call).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", undefined, "text is required (text)."],
    ["words alone", "Call the dentist", "input is text (16 characters), and an object passes."],
  ])("names what an input of %s lacks", async (_what, input, lacks) => {
    const { service } = open();
    expect(await service.call(MATE, "Notes", "add_note", input)).toEqual({
      text: `That input does not fit Notes's add_note: ${lacks}`,
      refused: "invalid",
    });
  });

  it("keeps an unsafe data reader from where projects live, and from an action that saves a file", async () => {
    const readers = { is: (taskId: string) => taskId === "task-1", holds: () => {} };
    const code = open({ name: "Code" }, { readers }, { kind: "github" });
    expect(await code.service.call(CREW, "Code", "list_notes", {})).toEqual({
      text: expect.stringContaining("Refused: an unsafe data reader reaches where"),
      refused: "refused",
    });
    const notes = open({}, { readers });
    expect(await notes.service.call(CREW, "Notes", "export_notes", {})).toEqual({
      text: expect.stringContaining("which an unsafe data reader cannot open"),
      refused: "refused",
    });
    expect(code.binding.call).not.toHaveBeenCalled();
    expect(notes.binding.call).not.toHaveBeenCalled();
  });

  it("lets a panel call only what it declared", async () => {
    const { service, binding, ref } = open();
    service.setRule("mcp-notes", "list_notes", true, ref());
    const panel = service.forPanel({
      key: "workspace:notes",
      title: "Notes board",
      uses: [{ integration: "Notes", actions: ["list_notes"], why: "Shows your notes." }],
    });
    expect(await panel.call("Notes", "add_note", { text: "Call the dentist" })).toEqual({
      text: `Not run: this panel's manifest.json does not name "Notes"'s action "add_note" under "integrations". Name the connection, its actions or events, and why there.`,
      refused: "refused",
    });
    expect(binding.call).not.toHaveBeenCalled();
  });

  it("counts a panel's call its place could not take toward its failing reads", async () => {
    const { service, binding } = open(
      {},
      {},
      {
        prepare: async () => {
          throw new Error("npx is not installed");
        },
      },
    );
    const reads = vi.fn();
    const panel = service.forPanel({
      key: "workspace:notes",
      title: "Notes board",
      uses: [{ integration: "Notes", actions: ["list_notes"], why: "Shows your notes." }],
      reads,
    });
    expect(await panel.call("Notes", "list_notes", {})).toMatchObject({ refused: "refused" });
    expect(reads).toHaveBeenCalledWith(
      { kind: "call", integration: "mcp-notes", place: "Notes", action: "list_notes" },
      "Error: npx is not installed",
    );
    expect(binding.call).not.toHaveBeenCalled();
  });
});

describe("the events a rule may listen for", () => {
  it("tells a rule everything it saves of one", () => {
    const { service, ref } = open();
    service.configure("mcp-notes", { paused: true, useOn: ["garden"] });
    expect(service.listenable("notes", "note_added")).toEqual({
      integration: "mcp-notes",
      connection: ref(),
      name: "Notes",
      event: "note_added",
      label: "A note is added",
      kind: "mcp",
      every: 5,
      shared: true,
      filters: [{ name: "shelf", label: "Shelf" }],
      checkFilter: NOTE_ADDED.checkFilter,
      atOnce: true,
      paused: true,
      useOn: ["garden"],
    });
    expect(service.listenable("Notes", "note_dropped")).toBeUndefined();
    expect(service.listenable("Diary", "note_added")).toBeUndefined();
  });

  it("reads what is connected once for a pass over many rules", async () => {
    const { service, connections, ref } = open();
    const pass = service.reading();
    expect(pass.listenable("Notes", "note_added")).toMatchObject({ connection: ref() });
    connections.pop();
    expect(pass.listenable("Notes", "note_added")).toBeDefined();
    const garden = pass.look("mcp-notes", "note_added", "6", { shelf: "work" }, "c-another");
    await expect(garden).rejects.toThrow("Notes was removed or replaced since the rule was saved.");
    expect(service.listenable("Notes", "note_added")).toBeUndefined();
  });

  it("lets a watch make only a read that is on and allowed", () => {
    const { service, ref } = open();
    const consent = (read: string) => {
      const watch = service.listenable("Notes", "answer_changed")?.watch;
      expect(watch?.signIn).toBe(ref());
      return watch?.consent({ read });
    };
    expect(consent("list_notes")).toBe("asks");
    service.setRule("mcp-notes", "list_notes", true, ref());
    expect(consent("list_notes")).toBe("allowed");
    expect(consent("add_note")).toEqual({
      off: 'A watch reads one of list_notes, not "add_note".',
    });
    service.configure("mcp-notes", { actions: { list_notes: false } });
    expect(consent("list_notes")).toEqual({
      off: "Notes's action list_notes is off. The captain turns it on in Settings → Integrations.",
    });
  });

  it("looks with the cursor and filter it was given", async () => {
    const { service, binding, ref } = open();
    const look = await service.look("mcp-notes", "note_added", "6", { shelf: "work" }, ref());
    expect(look).toEqual({ cursor: "7", items: [{ id: "7", summary: "Call the dentist" }] });
    expect(binding.look).toHaveBeenCalledWith("mcp-notes", "note_added", "6", { shelf: "work" });
  });

  it.each([
    [
      "the connection is another",
      {},
      "note_added",
      {},
      "c-another",
      "Notes was removed or replaced since the rule was saved.",
    ],
    [
      "it tells no such event",
      {},
      "note_dropped",
      {},
      undefined,
      'Notes has no event "note_dropped". Its events: note_added, answer_changed.',
    ],
    [
      "it tells of nothing",
      { events: undefined },
      "note_added",
      {},
      undefined,
      "Notes tells of nothing.",
    ],
    [
      "the event takes no such filter",
      {},
      "note_added",
      { drawer: "top" },
      undefined,
      "This event does not declare that filter.",
    ],
    [
      "the watch names no read",
      {},
      "answer_changed",
      { read: "add_note" },
      undefined,
      'A watch reads one of list_notes, not "add_note".',
    ],
  ] as [
    string,
    Partial<IntegrationConnection>,
    string,
    Record<string, string>,
    string | undefined,
    string,
  ][])("refuses a look when %s", async (_when, change, event, filter, connection, words) => {
    const { service, binding } = open(change);
    await expect(service.look("mcp-notes", event, null, filter, connection)).rejects.toThrow(words);
    expect(binding.look).not.toHaveBeenCalled();
  });

  it("refuses a look while paused, and one for a project its Use on leaves out", async () => {
    const { service } = open();
    const look = (project?: string) =>
      service.look("mcp-notes", "note_added", null, undefined, undefined, MATE, project);
    service.configure("mcp-notes", { useOn: ["garden"] });
    await expect(look("studio")).rejects.toThrow("Notes's Use on leaves out this task's project");
    await expect(look()).rejects.toThrow("Notes's Use on lists only some projects");
    expect(await look("garden")).toMatchObject({ cursor: "7" });
    service.configure("mcp-notes", { paused: true });
    await expect(look("garden")).rejects.toThrow("Notes is paused.");
  });

  it("reads no project of its own for a look a task's own rule makes", async () => {
    const { service } = open({}, { projectOf: () => "garden" });
    service.configure("mcp-notes", { useOn: ["garden"] });
    const look = service.look("mcp-notes", "note_added", null, undefined, undefined, CREW);
    expect(await look).toMatchObject({ cursor: "7" });
  });

  it("refuses a look before the saved keys are ready, and at a place that takes none", async () => {
    const waiting = open({}, { keysReady: { wait: async () => false, end: () => {} } });
    await expect(waiting.service.look("mcp-notes", "note_added", null)).rejects.toThrow(
      "Infinitary stopped before its Secrets and sign-ins were ready, so nothing ran.",
    );
    expect(waiting.binding.look).not.toHaveBeenCalled();
    const mute = open({}, {}, { look: undefined });
    await expect(mute.service.look("mcp-notes", "note_added", null)).rejects.toThrow(
      'Notes has no event "note_added".',
    );
  });

  it("tells a watch its forge sign-in, and that the administrator denies its read", () => {
    const deniedMcpTools = [JSON.stringify({ serverCommand: COMMAND, tools: ["list_notes"] })];
    const { service } = open(
      { forgeSignIn: "github.example.com" },
      { mcpPolicy: () => ({ allowedMcpServers: null, deniedMcpTools }) },
    );
    const watch = service.listenable("Notes", "answer_changed")?.watch;
    expect(watch?.signIn).toBe("github.example.com");
    expect(watch?.consent({ read: "list_notes" })).toEqual({
      off: "Notes's tool list_notes is denied by the administrator's policy, so nothing was sent. Its other tools still run.",
    });
  });

  it("keeps a place's own words out of a failed look where its answers are kept for days", async () => {
    const failing = (change: Partial<IntegrationConnection>) =>
      open(
        change,
        {},
        {
          look: async () => {
            throw new PlaceError("Notes did not answer: Dentist moved", "Dentist moved");
          },
        },
      ).service.look("mcp-notes", "note_added", null);
    await expect(failing({})).rejects.toThrow("Notes did not answer: Dentist moved");
    const kept = { fence: "notes-data", kept: { days: 30, what: "notes" } };
    await expect(failing(kept)).rejects.toThrow(/^(?!.*Dentist moved).*Notes did not answer/);
  });

  it("marks a look's words as the place's for whoever reads them, and not for Settings' preview", async () => {
    const { service } = open({ fence: "notes-data" });
    const look = (raw?: boolean) =>
      service.look(
        "mcp-notes",
        "note_added",
        null,
        undefined,
        undefined,
        MATE,
        null,
        undefined,
        raw,
      );
    expect((await look()).items[0]?.summary).toMatch(/notes-data[\s\S]*Call the dentist/);
    expect((await look(true)).items[0]?.summary).toBe("Call the dentist");
  });
});

describe("adding a connection", () => {
  const place = (
    kind: IntegrationKind,
    bound: Partial<IntegrationBinding>,
  ): IntegrationBinding => ({
    kind,
    connections: () => [],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "" }),
    ...bound,
  });
  const serviceOf = (...bindings: IntegrationBinding[]) =>
    new IntegrationsService({
      bindings,
      store: new IntegrationSettingsStore(join(scratchDir("fm-service-owners-"), "saved")),
    });

  it("refuses a kind that is not added that way", async () => {
    const service = serviceOf(place("google", {}), place("mcp", {}));
    await expect(service.add("google", {})).rejects.toThrow(
      "Google is connected by signing in, not added from a form.",
    );
    await expect(service.signIn("mcp")).rejects.toThrow(
      "MCP server is not signed in to from here in this version of the app.",
    );
  });

  it("lets go of a name whose addition failed, and says why it failed", async () => {
    const add = vi.fn(async (): Promise<string> => {
      throw new Error("npx is not installed");
    });
    const service = serviceOf(place("mcp", { add }));
    await expect(service.add("mcp", { name: "Notes" })).rejects.toThrow("npx is not installed");
    add.mockResolvedValueOnce("mcp-notes");
    expect(await service.add("mcp", { name: "Notes" })).toMatchObject({
      id: "mcp-notes",
      view: { integrations: [] },
    });
  });

  it("holds an id for one addition at a time, and gives no place an id it cannot have", async () => {
    let finish = (_id: string) => {};
    const held: (boolean | undefined)[] = [];
    const add: NonNullable<IntegrationBinding["add"]> = (_input, claim) => {
      held.push(claim?.("mcp-diary"));
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const service = serviceOf(place("mcp", { add }));
    const first = service.add("mcp", { name: "Diary one" });
    const end = finish;
    const second = service.add("mcp", { name: "Diary two" });
    await expect(service.add("mcp", { name: "mcp-diary" })).rejects.toThrow("mcp-diary");
    end("mcp-diary");
    finish("mcp-other");
    await Promise.all([first, second]);
    const third = service.add("mcp", { name: "Diary two" });
    finish("mcp-diary");
    await third;
    expect(held).toEqual([true, false, true]);
    const ids: (boolean | undefined)[] = [];
    const strict = serviceOf(
      place("mcp", {
        add: async (_input, claim) => {
          ids.push(claim?.("not an id"));
          return "mcp-notes";
        },
      }),
    );
    await strict.add("mcp", {});
    expect(ids).toEqual([false]);
  });

  it("hands an addition its sign-in, app and key, shows the page it opened, and ends with Cancel", async () => {
    const page = { page: "https://notes.example.com/authorize", again: async () => {} };
    const add = vi.fn<NonNullable<IntegrationBinding["add"]>>(
      (_input, _claim, signIn) =>
        new Promise<string>((_resolve, reject) => {
          signIn?.opened?.(page);
          signIn?.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const service = serviceOf(place("mcp", { add }));
    const app = { clientId: "studio-client" };
    const key = { variable: "NOTES_KEY", keep: async () => undefined };
    const input = { url: "https://notes.example.com/mcp" };
    const adding = service.add("mcp", input, true, "attempt-1", app, key);
    expect(add).toHaveBeenCalledWith(
      input,
      expect.any(Function),
      { signal: expect.any(AbortSignal), opened: expect.any(Function), app },
      key,
    );
    expect(service.view().signingIn).toEqual({
      name: "MCP server",
      attempt: "attempt-1",
      page: page.page,
    });
    service.cancelSignIn("attempt-1");
    await expect(adding).rejects.toThrow("The sign-in was cancelled.");
    expect(service.view().signingIn).toBeUndefined();
    const plain = service.add("mcp", input);
    expect(add.mock.lastCall?.[2]).toBeUndefined();
    plain.catch(() => {});
  });

  it("opens no sign-in before the kind's notice is accepted, and hands the target to the one it opens", async () => {
    const signIn = vi.fn(async () => "google");
    const service = serviceOf(place("google", { signIn }));
    await expect(service.signIn("google")).rejects.toThrow("Google");
    expect(signIn).not.toHaveBeenCalled();
    const target = { add: true } as const;
    expect(await service.signIn("google", { noticeAccepted: true }, target)).toMatchObject({
      id: "google",
      view: { integrations: [] },
    });
    expect(signIn).toHaveBeenCalledWith(
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(AbortSignal),
      target,
    );
  });

  it("opens no sign-in under a name another connection holds, and names it", async () => {
    const signIn = vi.fn(async () => "stand-in");
    const notes = open({ name: "Stand-in" }).binding;
    const service = serviceOf(notes, place("stand-in", { signIn }));
    await expect(service.signIn("stand-in")).rejects.toThrow(
      "The MCP server named Stand-in already uses that name, so Stand-in cannot be added beside it. Remove that MCP server in Settings → Integrations, or ask your first mate to rename it, then sign in to Stand-in again.",
    );
    expect(signIn).not.toHaveBeenCalled();
  });

  it("opens no sign-in under a name an addition holds until that ends", async () => {
    let finish = (_id: string) => {};
    const add = () => new Promise<string>((resolve) => (finish = resolve));
    const signIn = vi.fn(async () => "stand-in");
    const service = serviceOf(place("mcp", { add }), place("stand-in", { signIn }));
    const adding = service.add("mcp", { name: "Stand-in" });
    await expect(service.signIn("stand-in")).rejects.toThrow(
      "An integration named Stand-in is being added, so Stand-in cannot be added beside it until that ends. Then sign in to Stand-in again.",
    );
    finish("mcp-stand-in");
    await adding;
    expect(await service.signIn("stand-in")).toMatchObject({ id: "stand-in" });
  });

  it("opens no sign-in under a name of the app's own events, or one a signed-out kind keeps", async () => {
    const signIn = vi.fn(async () => "stand-in");
    const own = open({ id: "stand-in" }, {}, { kind: "stand-in", signIn });
    own.store.write({ "stand-in": { name: "Tasks" } });
    await expect(own.service.signIn("stand-in")).rejects.toThrow(
      "Tasks names the app's own Tasks events, so Stand-in cannot be added under it.",
    );
    const { store } = open();
    store.write({ google: { name: "Stand-in" } });
    const google = place("google", { identity: { id: "google", name: "Google" } });
    const bindings = [google, place("stand-in", { signIn })];
    await expect(new IntegrationsService({ bindings, store }).signIn("stand-in")).rejects.toThrow(
      "Stand-in belongs to your Google connection, so Stand-in cannot be added under it.",
    );
    expect(signIn).not.toHaveBeenCalled();
  });

  it("holds a sign-in's name while its page is open, and ends it with Cancel's words", async () => {
    const signIn: NonNullable<IntegrationBinding["signIn"]> = (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const service = serviceOf(
      place("stand-in", { signIn }),
      place("mcp", { add: async () => "mcp-a" }),
    );
    const signing = service.signIn("stand-in");
    await expect(service.add("mcp", { name: "Stand-in" })).rejects.toThrow("Stand-in");
    service.cancelSignIn();
    await expect(signing).rejects.toThrow("The sign-in was cancelled.");
  });

  it("says why a sign-in failed, ends what it held, and lets the next one take the name", async () => {
    let over: AbortSignal | undefined;
    const signIn = vi.fn(async (_signal, _settle, ended): Promise<string> => {
      over = ended;
      throw new Error("the page was closed");
    }) as unknown as NonNullable<IntegrationBinding["signIn"]>;
    const service = serviceOf(
      place("stand-in", { signIn }),
      place("mcp", { add: async () => "mcp-a" }),
    );
    await expect(service.signIn("stand-in")).rejects.toThrow("the page was closed");
    expect(over?.aborted).toBe(true);
    expect(await service.add("mcp", { name: "Stand-in" })).toMatchObject({ id: "mcp-a" });
  });
});

describe("editing a connection", () => {
  it("keeps its name, pause and switches, and lets go of each once it is the default again", () => {
    const { service, store } = open({}, { ruleChanged: vi.fn() });
    const saved = () => store.read()["mcp-notes"];
    service.configure("mcp-notes", {
      name: "Diary",
      paused: true,
      actions: { sync_notes: false, add_note: false },
    });
    expect(saved()).toEqual({ name: "Diary", paused: true, off: ["add_note", "sync_notes"] });
    service.configure("mcp-notes", { useOn: null });
    expect(saved()).toEqual({ name: "Diary", paused: true, off: ["add_note", "sync_notes"] });
    expect(() => service.configure("mcp-notes", { actions: { drop_notes: false } })).toThrow(
      "Diary has no action drop_notes. Its actions: list_notes, add_note, export_notes, sync_notes.",
    );
    service.configure("mcp-notes", { name: null, paused: false, actions: { sync_notes: true } });
    expect(saved()).toEqual({ off: ["add_note"] });
    const view = service.configure("mcp-notes", { actions: { add_note: true } });
    expect(saved()).toBeUndefined();
    expect(view.integrations[0]).toMatchObject({ id: "mcp-notes", name: "Notes", paused: false });
  });

  it("ends an action's Always allow as it is turned off, and tells only of a changed switch", () => {
    const ruleChanged = vi.fn();
    const { service, ref } = open({}, { ruleChanged });
    service.setRule("mcp-notes", "add_note", true, ref());
    service.setRule("mcp-notes", "list_notes", true, ref());
    ruleChanged.mockClear();
    service.configure("mcp-notes", { paused: true });
    expect(ruleChanged).not.toHaveBeenCalled();
    service.configure("mcp-notes", { actions: { add_note: false, list_notes: true } });
    expect(ruleChanged).toHaveBeenCalledTimes(1);
    service.configure("mcp-notes", { actions: { add_note: true } });
    expect(service.roster()[0]).toMatchObject({
      actions: [
        { name: "list_notes", rule: "allow" },
        { name: "add_note", rule: "ask" },
        { name: "export_notes" },
        { name: "sync_notes" },
      ],
    });
  });

  it("changes a program's command only while it is the one that was opened", async () => {
    const editRuns = vi.fn(async (_id: string, _runs: string, _save: unknown) => {});
    const { service, connection } = open({}, {}, { editRuns });
    const edit = (expected?: string) => service.editRuns("mcp-notes", "npx notes", expected);
    await expect(edit()).rejects.toThrow("Only a local MCP server’s command can be edited here.");
    connection.canEditRuns = true;
    await expect(edit("an earlier revision")).rejects.toThrow(
      "The connection changed while saving. Open it again and retry.",
    );
    expect(editRuns).not.toHaveBeenCalled();
    expect((await edit()).integrations[0]).toMatchObject({ id: "mcp-notes", name: "Notes" });
    expect(editRuns).toHaveBeenCalledWith("mcp-notes", "npx notes", expect.any(Function));
  });

  it("gives a changed command its own reference, and answers a receipt where the list cannot refresh", async () => {
    let refresh = () => {};
    const editRuns: NonNullable<IntegrationBinding["editRuns"]> = async (_id, runs, commit) =>
      commit(() => Object.assign(at.connection, { runs }));
    const at = open(
      { canEditRuns: true, runs: "npx notes" },
      { push: () => refresh() },
      { editRuns },
    );
    at.service.configure("mcp-notes", { name: "Diary" });
    const before = at.ref();
    expect((await at.service.editRuns("mcp-notes", "npx diary")).integrations[0]).toMatchObject({
      name: "Diary",
      runs: "npx diary",
    });
    const after = at.ref();
    expect(after).not.toBe(before);
    refresh = () => {
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    };
    const receipt = await at.service.editRuns("mcp-notes", "npx journal");
    expect(at.ref()).not.toBe(after);
    const revision = at.service.view().integrations[0]?.runsRevision;
    expect(receipt).toEqual({
      integrations: [],
      addable: [],
      refreshPending: { id: "mcp-notes", name: "Diary", revision: expect.any(String) },
    });
    expect(receipt.refreshPending?.revision).toBe(revision);
    refresh = () => {
      throw new Error("the window is gone");
    };
    await expect(at.service.editRuns("mcp-notes", "npx notes")).rejects.toThrow(
      "the window is gone",
    );
  });
});
