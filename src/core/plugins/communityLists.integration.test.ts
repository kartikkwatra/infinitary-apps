import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import type { ListedAdds, ListedFound } from "@shared/listings";
import { type ManagedPolicy, UNMANAGED } from "@shared/managedPolicy";
import { newestListed } from "@shared/newestListed";
import { versionNote } from "@shared/versionNotes";
import { describe, expect, it, vi } from "vitest";
import {
  authorDesk,
  DESK,
  itemFiles,
  listed,
  listedHarness,
} from "../../../tests/helpers/listedAdds";
import { installSources } from "../../../tests/helpers/pluginInstallerHarness";
import { pngOf } from "../../../tests/helpers/pngs";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { communityLists } from "./communityLists";
import { addsCounted, type CountedAdds } from "./listedCount";
import { ListingNotes } from "./listingNotes";
import { ListingPictures, PUBLIC_FILES_URL } from "./listingPictures";
import { consentCardId } from "./pluginInstaller";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INF-17153's approved plan, part "community-lists": rows from the index read, "a runbook's files as
// text or a panel's reach", Add raising "the same consent card as asking the first mate", "already
// added" and "Blocked by your organization", through the real installer. Which commit a look shows is
// listedAdd.bounded.test.ts's. INF-19239's approved plan: Find answers "each with added, blocked, mine
// and update state".
/** A registry that says nothing beside its list. */
const NO_FACTS = { refresh: async () => {}, held: async () => ({ adds: null, of: () => ({}) }) };

async function community(
  policy: { now: ManagedPolicy } = { now: UNMANAGED },
  made: Parameters<typeof communityLists>[0]["made"] = {
    items: async () => [],
    login: () => undefined,
    links: () => [],
  },
  counted?: CountedAdds,
  facts: Parameters<typeof communityLists>[0]["facts"] = NO_FACTS,
) {
  const desk = authorDesk();
  const said: { files: Record<string, string>; asked: string[] } = { files: {}, asked: [] };
  const notes = new ListingNotes({
    filesUrl: PUBLIC_FILES_URL,
    fetchImpl: async (address) => {
      said.asked.push(String(address));
      const file = said.files[String(address)];
      return new Response(file ?? "", { status: file === undefined ? 404 : 200 });
    },
  });
  const h = await listedHarness(desk.dir, {
    policy: () => policy.now,
    noteOf: async (listing) =>
      versionNote((await notes.changes(listing)) ?? "", newestListed(listing).version),
    ...(counted ? { counted } : {}),
  });
  const DETAILS = "https://registry.test/details.json";
  const shots: { items: unknown[]; files: Record<string, Buffer>; asked: string[] } = {
    items: [],
    files: {},
    asked: [],
  };
  const pictures = new ListingPictures({
    dir: scratchDir("infinitary-community-pictures-"),
    detailsUrl: DETAILS,
    filesUrl: PUBLIC_FILES_URL,
    now: () => h.state.now,
    fetchImpl: async (address) => {
      const url = String(address);
      if (url === DETAILS) return Response.json({ version: 1, items: shots.items });
      shots.asked.push(url);
      const file = shots.files[url];
      return file ? new Response(new Uint8Array(file)) : new Response("", { status: 404 });
    },
  });
  const lists = communityLists({
    listings: h.listings,
    facts,
    pictures,
    notes,
    installer: h.installer,
    records: h.records,
    made,
    policy: () => policy.now,
  });
  return { desk, h, lists, shots, said };
}

/** How each found row stands, as Find draws it. */
const stands = ({ rows }: ListedFound) =>
  Object.fromEntries(
    rows.map(({ id, added, blocked, mine, update }) => [id, { added, blocked, mine, update }]),
  );

describe("Community's lists", () => {
  it("shows a runbook's files as text and what a panel's files reach, and keeps nothing", async () => {
    const { desk, h, lists } = await community();
    try {
      const notes = desk.commit("standup-notes", {
        ...itemFiles("runbook", "standup-notes", "1.0.0", "x"),
        "logo.png": "\u0089PNG\u0000",
        "parts/morning.md": "# Morning\n",
      });
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      h.list(
        listed("runbook", "standup-notes", [["1.0.0", notes]]),
        listed("panel", "tokyo-clock", [["1.0.0", clock]], {
          description: "Reads nothing of yours.",
        }),
      );
      const look = await lists.look("standup-notes");
      expect(look.state === "runbook" && look.files.map((file) => [file.name, file.text])).toEqual([
        ["crew.md", "End each report with a line for the notes.\n"],
        ["guide.md", "Gather yesterday.\n"],
        ["logo.png", undefined],
        ["mark.txt", "x"],
        ["parts/morning.md", "# Morning\n"],
        ["runbook.json", itemFiles("runbook", "standup-notes", "1.0.0", "x")["runbook.json"]],
      ]);
      expect(await lists.look("tokyo-clock")).toMatchObject({
        state: "panel",
        reach: { reads: ["tasks.board"], moves: false },
      });
      expect(h.cards()).toEqual([]);
      expect(h.records.get("standup-notes")).toBeUndefined();
      expect(h.records.get("tokyo-clock")).toBeUndefined();
      const staging = h.paths.pluginsStagingDir;
      expect(
        existsSync(staging) ? readdirSync(staging).filter((n) => n.startsWith(".look")) : [],
      ).toEqual([]);
    } finally {
      h.personal.dispose();
    }
  });

  it("adds through the card asking the first mate raises, and then says it is added", async () => {
    const { desk, h, lists } = await community();
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      h.list(listed("panel", "tokyo-clock", [["1.0.0", clock]]));
      const card = () => h.cards().find((one) => one.id === consentCardId("tokyo-clock"));
      const told = ({ title, meta, body, actions }: NonNullable<ReturnType<typeof card>>) => ({
        title,
        meta,
        body,
        actions,
      });
      await h.installer.install({ source: "listed", spec: "tokyo-clock" });
      const asked = card();
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "decline");
      await h.settled();
      expect(card()).toBeUndefined();

      expect(await lists.add("tokyo-clock")).toEqual({
        state: "asking",
        cardId: "card-plugin-tokyo-clock",
      });
      const pressed = card();
      if (!asked || !pressed) throw new Error("no consent card was raised");
      expect(told(pressed)).toEqual(told(asked));
      expect((await lists.view(false)).added).toEqual([]);
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "add");
      await h.settled();
      expect((await lists.view(false)).added).toEqual(["tokyo-clock"]);
      expect(h.records.view("tokyo-clock")?.commit).toBe(clock);
      const second = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.1.0", "x"));
      const both: [string, string][] = [
        ["1.0.0", clock],
        ["1.1.0", second],
      ];
      expect(stands(await lists.find({ words: "" }))).toEqual({ "tokyo-clock": { added: true } });
      h.list(listed("panel", "tokyo-clock", both));
      // A key typed reads the list as it was; opening Find asks for the newest.
      expect(stands(await lists.find({ words: "" }))).toEqual({ "tokyo-clock": { added: true } });
      expect(await lists.find({ words: "", read: "newest" })).toMatchObject({
        shared: { panel: 1, runbook: 0 },
        rows: [{ version: "1.1.0", commit: second, added: true, update: "1.1.0" }],
      });
      h.list(listed("panel", "tokyo-clock", [["1.0.0", clock]]));
      await lists.view(true);
      expect(await lists.add("tokyo-clock")).toEqual({ state: "added" });

      // Another author's listing under the id is not the one added, and says the name is taken.
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", clock]], {
          repository: "https://github.com/sam-r/desk",
          repositoryId: 987_654_321,
          author: "sam-r",
        }),
      );
      expect((await lists.view(true)).added).toEqual([]);
      const other = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.1.0", "y"));
      h.list(
        listed("panel", "tokyo-clock", [["1.1.0", other]], {
          repository: "https://github.com/sam-r/desk",
          repositoryId: 987_654_321,
          author: "sam-r",
        }),
      );
      expect(await lists.add("tokyo-clock")).toEqual({ state: "refused", why: "taken" });
    } finally {
      h.personal.dispose();
    }
  });

  // INF-19745's approved plan: "Sent once, when Add finishes", "Updates are not adds", "Your own
  // computer's adds of your own items never count", and the add card says so first.
  it("counts a finished add its card named, once, and no update, decline, address or own item", async () => {
    const counts: string[] = [];
    const counter = { on: true };
    const me = { login: undefined as string | undefined };
    const { desk, h, lists } = await community(
      undefined,
      undefined,
      addsCounted({
        counter: { countsAdds: () => counter.on, countAdd: (id) => counts.push(id) },
        login: () => me.login,
      }),
    );
    const NAMED = "Adding counts once toward this item's total, without saying who you are.";
    const body = (id: string) => h.cards().find((one) => one.id === consentCardId(id))?.body ?? "";
    const press = async (id: string, action: "add" | "decline") => {
      const named = body(id).includes(NAMED);
      h.supervisor.cardActions.act(consentCardId(id), action);
      await h.settled();
      return named;
    };
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      const notes = desk.commit(
        "standup-notes",
        itemFiles("runbook", "standup-notes", "1.0.0", "x"),
      );
      const list = [
        listed("panel", "tokyo-clock", [["1.0.0", clock]]),
        listed("runbook", "standup-notes", [["1.0.0", notes]]),
      ];
      h.list(...list);
      await lists.add("tokyo-clock");
      expect(await press("tokyo-clock", "decline")).toBe(true);
      expect(counts).toEqual([]);
      await lists.add("tokyo-clock");
      expect(counts).toEqual([]);
      expect(await press("tokyo-clock", "add")).toBe(true);
      expect(counts).toEqual(["tokyo-clock"]);

      const second = desk.commit(
        "standup-notes",
        itemFiles("runbook", "standup-notes", "1.1.0", "y"),
      );
      await lists.add("standup-notes");
      expect(await press("standup-notes", "add")).toBe(true);
      expect(counts).toEqual(["tokyo-clock", "standup-notes"]);
      h.list(
        listed("runbook", "standup-notes", [
          ["1.0.0", notes],
          ["1.1.0", second],
        ]),
      );
      await lists.view(true);
      await h.installer.update("standup-notes");
      expect(await press("standup-notes", "add")).toBe(false);
      expect(h.records.view("standup-notes")?.version).toBe("1.1.0");

      // Turned off, or their own: the card says nothing of a count, and turning it on before the click adds none.
      h.list(...list);
      await h.installer.uninstallPanel("tokyo-clock");
      counter.on = false;
      await lists.add("tokyo-clock");
      counter.on = true;
      expect(await press("tokyo-clock", "add")).toBe(false);
      await h.installer.uninstallPanel("tokyo-clock");
      me.login = "Ana-R";
      await lists.add("tokyo-clock");
      expect(await press("tokyo-clock", "add")).toBe(false);
      expect(h.records.view("tokyo-clock")?.version).toBe("1.0.0");
      expect(counts).toEqual(["tokyo-clock", "standup-notes"]);
    } finally {
      h.personal.dispose();
    }
  });

  // The approved plan for an item's page: "each skill with its line and its text, its card parts
  // and panels, the built-in it turns off", read "from the listed commit", as adding it serves them.
  it("says what a runbook holds from its files at the listed commit, as adding it then serves", async () => {
    const { desk, h, lists } = await community();
    try {
      const replaced = h.books.builtins().find(({ id }) => h.books.isOn(id));
      if (!replaced) throw new Error("no built-in runbook is on");
      const skill = "---\ndescription: Asks three questions.\n---\n\nAsk, then wait.\n";
      const commit = desk.commit("standup-notes", {
        "runbook.json": JSON.stringify({
          id: "standup-notes",
          name: "Standup notes",
          description: "Holds forty skills and no panels.",
          author: "Ana",
          version: "1.0.0",
          firstmate: "guide.md",
          firstmateWhen: "When someone asks for a note",
          crew: { file: "crew.md", when: { kind: ["review"] } },
          skills: "skills",
          parts: "parts",
          panels: ["panels/clock"],
          replaces: replaced.id,
        }),
        "guide.md": "Gather yesterday.\n",
        "crew.md": "End each report with a line for the notes.\n",
        "skills/quiz/SKILL.md": skill,
        "parts/receipt.html": "<p>Receipt</p>",
        ...Object.fromEntries(
          Object.entries(itemFiles("panel", "clock", "1.0.0", "x")).map(([name, text]) => [
            `panels/clock/${name}`,
            text,
          ]),
        ),
      });
      h.list(listed("runbook", "standup-notes", [["1.0.0", commit]]));
      const look = await lists.look("standup-notes");
      if (look.state !== "runbook" || !look.inside) throw new Error(JSON.stringify(look));
      expect(look.inside).toMatchObject({
        guide: "When someone asks for a note",
        crew: { sections: [[{ by: "kind", values: ["review"] }]] },
        skills: [{ name: "quiz", file: "skills/quiz/SKILL.md", line: "Asks three questions." }],
        parts: ["parts/receipt.html"],
        turnsOff: { id: replaced.id, name: replaced.name },
      });
      expect(look.files.find(({ name }) => name === "skills/quiz/SKILL.md")?.text).toBe(skill);

      expect(h.books.isOn(replaced.id)).toBe(true);
      await lists.add("standup-notes");
      h.supervisor.cardActions.act(consentCardId("standup-notes"), "add");
      await h.settled();
      expect(h.books.isOn(replaced.id)).toBe(false);
      const added = h.books.list().find(({ id }) => id === "standup-notes");
      expect(added?.panels?.map(({ title }) => title)).toEqual(look.inside.panels);
      expect(look.inside.panels).toHaveLength(1);
    } finally {
      h.personal.dispose();
    }
  });

  // The same plan: "Both show versions with their days, the license, the clickable repository
  // address ... and more by the same person", and a withdrawn item's page.
  it("says what the list knows of an item, whether or not its files can be shown", async () => {
    const { desk, h, lists } = await community();
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.1.0", "x"));
      const day = (version: string, listedOn: string) => ({ version, commit: clock, listedOn });
      const other = (id: string, listedOn: string, change = {}) =>
        listed("panel", id, [], { versions: [day("1.0.0", listedOn)], ...change });
      h.list(
        listed("panel", "tokyo-clock", [], {
          versions: [day("1.0.0", "2026-11-02"), day("1.1.0", "2026-12-20")],
        }),
        other("early-clock", "2026-10-01"),
        other("late-clock", "2026-12-01", { author: "Ana-R" }),
        other("sams-clock", "2026-12-02", { author: "sam-r" }),
        other("bad-clock", "2026-12-03", { withdrawn: { reason: "harmful" } }),
      );
      const { state, about } = await lists.look("tokyo-clock");
      expect(state).toBe("panel");
      expect(about).toMatchObject({
        row: { id: "tokyo-clock", version: "1.1.0", license: "MIT", repository: DESK },
        versions: [
          { version: "1.1.0", listedOn: "2026-12-20" },
          { version: "1.0.0", listedOn: "2026-11-02" },
        ],
      });
      expect(about?.withdrawn).toBeUndefined();
      expect(about?.more.map(({ id }) => id)).toEqual(["late-clock", "early-clock"]);
      expect(await lists.look("bad-clock")).toMatchObject({
        state: "refused",
        why: "withdrawn",
        about: { row: { id: "bad-clock" }, withdrawn: { reason: "harmful" } },
      });
      expect(h.state.fetched).toHaveLength(1);
      expect((await lists.look("no-such-clock")).about).toBeUndefined();
    } finally {
      h.personal.dispose();
    }
  });

  it("marks what the organization blocks, and never fetches it to look or to add", async () => {
    const policy = { now: installSources(["git:github.com/sam-r"]) };
    const { desk, h, lists } = await community(policy);
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      const own = { repository: "https://github.com/sam-r/desk", author: "sam-r" };
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", clock]]),
        listed("panel", "sams-clock", [["1.0.0", clock]], own),
      );
      expect((await lists.view(true)).blocked).toEqual(["tokyo-clock"]);
      expect(stands(await lists.find({ words: "" }))).toEqual({
        "sams-clock": {},
        "tokyo-clock": { blocked: true },
      });
      expect(await lists.look("tokyo-clock")).toMatchObject({
        state: "refused",
        why: "blocked",
        about: { row: { id: "tokyo-clock", blocked: true } },
      });
      expect(await lists.add("tokyo-clock")).toEqual({ state: "refused", why: "blocked" });
      expect(h.state.fetched).toEqual([]);
      policy.now = UNMANAGED;
      expect((await lists.view(false)).blocked).toEqual([]);
      expect(await lists.look("tokyo-clock")).toMatchObject({ state: "panel" });
      expect(h.state.fetched[0]?.spec).toBe(`${DESK}#${clock}`);
    } finally {
      h.personal.dispose();
    }
  });

  // INF-21958's approved plan, "What a new version asks you": the note is "shown on the item's page
  // and on the Update row of people who added it".
  it("says what each version brings on the item's page and on the row of who added it", async () => {
    const policy = { now: UNMANAGED };
    const { desk, h, lists, said } = await community(policy);
    try {
      const commit = (version: string) =>
        desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", version, "x"));
      const changes = (at: string) => `${PUBLIC_FILES_URL}ana-r/desk/${at}/tokyo-clock/CHANGES.md`;
      const first = commit("1.0.0");
      h.list(listed("panel", "tokyo-clock", [["1.0.0", first]]));
      await lists.add("tokyo-clock");
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "add");
      await h.settled();
      const row = () => {
        const { update, updateNote } = h.records.view("tokyo-clock") ?? {};
        return { update, updateNote };
      };

      const second = commit("1.1.0");
      said.files[changes(second)] =
        "# Changes\n\n## 1.1.0\n\nAdds Tokyo's sunrise.\n\n## 1.0.0\n\nThe first.\n";
      const two: [string, string][] = [
        ["1.0.0", first],
        ["1.1.0", second],
      ];
      h.list(listed("panel", "tokyo-clock", two));
      await lists.view(true);
      await vi.waitFor(() =>
        expect(row()).toEqual({ update: "1.1.0", updateNote: "Adds Tokyo's sunrise." }),
      );
      expect((await lists.look("tokyo-clock")).about?.versions).toMatchObject([
        { version: "1.1.0", note: "Adds Tokyo's sunrise." },
        { version: "1.0.0", note: "The first." },
      ]);
      expect(said.asked).toEqual([changes(second)]);

      // The next version's author wrote nothing, so the last note is not left standing for it.
      const third = commit("1.2.0");
      h.list(listed("panel", "tokyo-clock", [...two, ["1.2.0", third]]));
      await lists.view(true);
      expect(row()).toEqual({ update: "1.2.0", updateNote: undefined });
      await vi.waitFor(() => expect(said.asked).toEqual([changes(second), changes(third)]));

      // A place the organization does not allow is never reached for a note.
      policy.now = installSources(["git:github.com/sam-r"]);
      h.list(listed("panel", "tokyo-clock", [...two, ["1.3.0", commit("1.3.0")]]));
      await lists.view(true);
      await lists.look("tokyo-clock");
      expect(said.asked).toHaveLength(2);
    } finally {
      h.personal.dispose();
    }
  });

  // INF-19745's approved plan, part "most-added": Find's Order menu, and "a missing file".
  it("offers the most added only once the totals were read", async () => {
    const read = { adds: null as ReadonlyMap<string, ListedAdds> | null };
    const { h, lists } = await community(undefined, undefined, undefined, {
      refresh: async () => {},
      held: async () => ({ ...read, of: () => ({}) }),
    });
    try {
      h.list(listed("panel", "tokyo-clock", [["1.0.0", "a".repeat(40)]]));
      const offered = async () => (await lists.find({ words: "", read: "newest" })).orders;
      expect(await offered()).toEqual(["newest", "updated"]);
      read.adds = new Map([["tokyo-clock", { total: 1200, month: 45 }]]);
      expect(await offered()).toEqual(["newest", "added", "updated"]);
    } finally {
      h.personal.dispose();
    }
  });

  // The approved plan for a picture of every shared panel: Find and an item's page show the picture
  // recorded for the listed version. Which bytes are handed over is listingPictures.bounded's.
  it("gives a panel's row its pictures at the listed version, and a blocked author's none", async () => {
    const policy = { now: UNMANAGED };
    const { h, lists, shots } = await community(policy);
    try {
      const commit = "a".repeat(40);
      const dark = pngOf(640, 460, { shade: 1 });
      const sha256 = createHash("sha256").update(dark).digest("hex");
      const drawn = { sha256, width: 640, height: 460 };
      const entry = (id: string, at = commit) => ({
        id,
        commit: at,
        pictures: [{ path: "preview-dark.png", bytes: dark.length, ...drawn }],
      });
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", commit]]),
        listed("panel", "newer-clock", [["1.0.0", commit]]),
      );
      shots.items = [entry("tokyo-clock"), entry("newer-clock", "b".repeat(40))];
      const url = `https://raw.githubusercontent.com/ana-r/desk/${commit}/tokyo-clock/preview-dark.png`;
      shots.files[url] = dark;
      const shown = async (read?: "newest") =>
        Object.fromEntries(
          (await lists.find({ words: "", ...(read ? { read } : {}) })).rows.map((row) => [
            row.id,
            row.pictures,
          ]),
        );
      expect(await shown("newest")).toEqual({
        "tokyo-clock": [{ theme: "dark", ...drawn }],
        "newer-clock": undefined,
      });
      // The list says which picture there is; its bytes are read only when a window comes to draw it.
      expect(shots.asked).toEqual([]);

      policy.now = installSources(["git:github.com/sam-r"]);
      expect(await shown()).toEqual({ "tokyo-clock": undefined, "newer-clock": undefined });
      expect(await lists.picture({ id: "tokyo-clock", sha256 })).toEqual({ png: null });
      expect(shots.asked).toEqual([]);

      policy.now = UNMANAGED;
      expect(await lists.picture({ id: "tokyo-clock", sha256 })).toEqual({
        png: dark.toString("base64"),
      });
      expect(shots.asked).toEqual([url]);
    } finally {
      h.personal.dispose();
    }
  });

  it("says which listings are the captain's own, by their sign-in in any letter case", async () => {
    const item = { kind: "panel" as const, name: "Clock", folder: "/panels/clock" };
    const { h, lists } = await community(undefined, {
      items: async () => [
        { ...item, id: "tokyo-clock" },
        { ...item, id: "sams-clock" },
        { ...item, id: "notes" },
      ],
      login: () => "Ana-R",
      // The approved plan for linked copies: one shared under another name is theirs by its saved link.
      links: () => [
        { listing: "ana-notes", kind: "panel", item: "notes", repositoryId: 7, author: "ana-r" },
      ],
    });
    try {
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", "a".repeat(40)]]),
        listed("runbook", "standup-notes", [["1.0.0", "a".repeat(40)]]),
        listed("panel", "sams-clock", [["1.0.0", "a".repeat(40)]], { author: "sam-r" }),
        listed("panel", "ana-notes", [["1.0.0", "a".repeat(40)]], { repositoryId: 7 }),
      );
      expect(stands(await lists.find({ words: "", read: "newest" }))).toEqual({
        "ana-notes": { mine: true },
        "sams-clock": {},
        "standup-notes": {},
        "tokyo-clock": { mine: true },
      });
    } finally {
      h.personal.dispose();
    }
  });

  it("says why nothing can be shown or added", async () => {
    const { desk, h, lists } = await community();
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      const both = async (id: string) => {
        const { about: _, ...look } = await lists.look(id);
        return [look, await lists.add(id)];
      };
      const why = (reason: string) => [
        { state: "refused", why: reason },
        { state: "refused", why: reason },
      ];
      h.list(
        listed("panel", "lost-clock", [["1.0.0", "0".repeat(40)]]),
        listed("panel", "bad-clock", [["1.0.0", clock]], { withdrawn: { reason: "harmful" } }),
        listed("panel", "tokyo-clock", [["2.0.0", clock]]),
      );
      expect(await both("no-such-clock")).toEqual(why("unlisted"));
      expect(await both("bad-clock")).toEqual(why("withdrawn"));
      expect(await both("lost-clock")).toEqual(why("unfetched"));
      expect(await both("tokyo-clock")).toEqual(why("unusable"));
      h.state.index = { version: 2, items: [] };
      h.state.now += 25 * 60 * 60 * 1000;
      expect(await both("tokyo-clock")).toEqual(why("unreadable"));
      h.state.index = null;
      expect(await both("tokyo-clock")).toEqual(why("out-of-reach"));
      expect(h.cards()).toEqual([]);
    } finally {
      h.personal.dispose();
    }
  });
});
