import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import type { ShareRequest } from "@shared/listingShare";
import type { Listing } from "@shared/listings";
import type {
  CopiesView,
  CopyChangeRequest,
  CopySide,
  LinkedItem,
  SharedCopy,
} from "@shared/sharedCopies";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { showCommunityTab } from "../../src/renderer/src/settings/communityTabs";
import { type FakeBridge, fakeBridge } from "./bridge";
import { button, gone, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { aboutIn, foundIn, type SharedList } from "./sharedList";
import { openSize, openWindow } from "./window";

/**
 * How the person's own item stands beside the copy they shared (its approved
 * plan: "one saved link", four lines, "Keep to myself", "never guess when it
 * cannot be read", and "Bring it in" or "Bring together" where GitHub is
 * ahead; and the ask that what changed is told in the words of
 * commits and tasks, never as a line-by-line comparison). What the home
 * answers is given here; src/core/listings/sharedCopies.integration.test.ts
 * owns how it knows.
 */

const HOUR = 3_600_000;
const OWN_UNREAD = "Your copy could not be compared, so it may have changed.";
const BOTH_NOTES = "Bring both copies of notes together";
const commit = (words: string) => ({
  words,
  at: new Date(2026, 11, 24, 12).getTime(),
  by: "sam-r",
  url: "https://github.com/ana-r/computers/commit/4be1c07",
});
const side = (change: Partial<CopySide>): CopySide => ({
  files: ["panel.tsx"],
  moreFiles: 0,
  changes: [],
  moreChanges: 0,
  ...change,
});
const YOURS = {
  ...side({
    files: ["panel.tsx", "plugin.json"],
    changes: [
      {
        words: "The computers panel shows battery level.",
        at: Date.now() - HOUR,
        task: { id: "t-battery", key: "PER-41", title: "Show battery level" },
      },
    ],
  }),
  seen: "state-1",
};
const THEIRS = side({ changes: [commit("Fix the disk bar on small windows")] });

const shared = (
  id: string,
  copy: Partial<SharedCopy> & Pick<SharedCopy, "stands">,
): LinkedItem => ({
  kind: "panel",
  id,
  name: id,
  stands: "shared",
  version: "1.0.0",
  listing: `infinitary-panel-${id}`,
  copy: { readAt: Date.now() - HOUR, ...copy },
});

const LISTED: Listing = {
  id: "infinitary-panel-computers",
  kind: "panel",
  name: "Computers",
  description: "Your computers at a glance.",
  author: "ana-r",
  repository: "https://github.com/ana-r/computers",
  repositoryId: 123_456_789,
  folder: "computers",
  license: "MIT",
  versions: [{ version: "1.0.0", commit: "d".repeat(40), listedOn: "2026-12-27" }],
};
const LIST: SharedList = { state: "ready", readAt: Date.now(), listings: [LISTED] };

const names = (root: Element) =>
  [...root.querySelectorAll("button")].map(
    (one) => one.getAttribute("aria-label") ?? one.textContent,
  );
const mineRow = (id: string) => shown(`[data-setting="community-mine-panel-${id}"]`);
const line = (row: Element) => row.querySelector("[data-mine-stands]")?.textContent;

/** One window for the whole file, as `openWindow` draws it; each test opens Mine anew. */
let bridge: FakeBridge;
let opened: string[] = [];
beforeAll(async () => {
  bridge = fakeBridge(freshHome());
  bridge.answer("inf:app:open-external", (url) => {
    opened.push(url);
    return { ok: true };
  });
  bridge.answer("inf:settings:listings:find", (ask) => foundIn(LIST, ask));
  bridge.answer("inf:settings:listings:look", (id) => ({
    state: "refused",
    why: "unfetched",
    about: aboutIn(LIST, id),
  }));
  await openSize();
  await openWindow(bridge);
});
beforeEach(async () => {
  opened = [];
  useShellStore.getState().setView("home");
  await gone("[data-community]");
  // Were Mine still the chosen tab, StrictMode would run its opening twice as Community mounts.
  showCommunityTab("find");
});
const copies = () => bridge.requests("inf:settings:listings:copies");
async function openMine(view: () => CopiesView) {
  const before = copies().length;
  bridge.answer("inf:settings:listings:copies", view);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Community", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Mine", exact: true }));
  // Opening Mine asks the home to read GitHub, after drawing what it holds; until
  // then the rows are the ones the window last read.
  await expect.poll(() => copies().slice(before)).toContainEqual([true]);
}

test("each shared item says which copy is ahead, and tells what changed in words", async () => {
  const items = [
    shared("level", { stands: "in-step" }),
    shared("computers", { stands: "yours", yours: YOURS }),
    shared("clock", { stands: "theirs", theirs: THEIRS }),
    shared("notes", { stands: "both", yours: YOURS, theirs: THEIRS }),
    shared("silent", { stands: "yours", yours: { ...side({}), seen: "state-2" } }),
  ];
  await openMine(() => ({ items, unmatched: [] }));

  for (const [id, words, buttons] of [
    [
      "level",
      "Shared as version 1.0.0.",
      ["level", "Share a new version of level", "Take level back"],
    ],
    [
      "computers",
      "Shared as version 1.0.0. Yours has changed since.",
      [
        "computers",
        "Share a new version of computers",
        "Take computers back",
        "What changed in computers",
        "Keep to myself: computers",
      ],
    ],
    // Nothing of the person's is new, so there is no version to make.
    [
      "clock",
      "Shared as version 1.0.0. The shared copy has a change yours does not.",
      [
        "clock",
        "Bring the shared copy's change into clock",
        "Take clock back",
        "What changed in clock",
      ],
    ],
    [
      "notes",
      "Shared as version 1.0.0. Both copies have changed since.",
      ["notes", BOTH_NOTES, "Take notes back", "What changed in notes"],
    ],
  ] as const) {
    const row = await mineRow(id);
    expect(line(row), id).toBe(words);
    expect([...names(row)].sort(), id).toEqual([...buttons].sort());
  }

  // What changed opens and closes by keys: the task's words, its key, then the files.
  const computers = await mineRow("computers");
  const what = button(computers, "What changed in computers");
  what.focus();
  await userEvent.keyboard("{Enter}");
  const told = await shown('[data-setting="community-mine-panel-computers"] .fm-copy-told');
  expect(told.textContent).toContain("The computers panel shows battery level.");
  expect(told.querySelector("[data-copy-files]")?.textContent).toBe(
    "Files: panel.tsx and plugin.json.",
  );
  button(told, "PER-41 Show battery level");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => computers.querySelector(".fm-copy-told")).toBeNull();

  // Both changed: each copy's own words under its own name; a commit names its author and opens on GitHub.
  const notes = await mineRow("notes");
  button(notes, "What changed in notes").click();
  await expect
    .poll(() =>
      [...notes.querySelectorAll("[data-copy-side]")].map((one) => one.getAttribute("aria-label")),
    )
    .toEqual(["Your copy", "The shared copy"]);
  const theirs = notes.querySelector('[data-copy-side="theirs"]') as HTMLElement;
  expect(theirs.textContent).toContain("Fix the disk bar on small windows");
  expect(theirs.textContent).toContain("by sam-r");
  expect(theirs.querySelector("time")?.textContent).toBe("Dec 24, 2026");
  button(theirs, "On GitHub: Fix the disk bar on small windows").click();
  await expect.poll(() => opened).toEqual(["https://github.com/ana-r/computers/commit/4be1c07"]);

  // With nothing kept that describes it, the row says so and still names the file.
  const silent = await mineRow("silent");
  button(silent, "What changed in silent").click();
  await expect
    .poll(() => silent.querySelector("[data-copy-no-words]")?.textContent)
    .toBe("Nothing describes this change.");
  expect(silent.querySelector("[data-copy-files]")?.textContent).toBe("Files: panel.tsx.");
});

/** The home starts a task for each press and says so on the item from then on. */
function startsBringing() {
  let items = [
    shared("computers", { stands: "theirs", theirs: THEIRS }),
    shared("notes", { stands: "both", yours: YOURS, theirs: THEIRS }),
  ];
  const asked: ShareRequest[] = [];
  bridge.answer("inf:settings:share", (request) => {
    asked.push(request);
    items = items.map((one) =>
      one.id === request.id ? { ...one, open: "share" as const, bringing: true as const } : one,
    );
    return { started: true, taskId: "t-bring", title: "Bring changes in", already: false };
  });
  return { asked, view: (): CopiesView => ({ items, unmatched: [] }) };
}
const BRINGING =
  "Bringing in what changed on GitHub. A card asks you before anything in yours changes.";
const BRING_COMPUTERS = "Bring the shared copy's change into computers";

test("one key press starts bringing GitHub's change in, and the row says a card asks first", async () => {
  const { asked, view } = startsBringing();
  await openMine(view);
  for (const [id, name, label] of [
    ["computers", BRING_COMPUTERS, "Bring it in"],
    ["notes", BOTH_NOTES, "Bring together"],
  ] as const) {
    const press = button(await mineRow(id), name);
    // The word it shows while a press is on its way is held in the button too.
    expect(press.textContent).toContain(label);
    press.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(async () => line(await mineRow(id))).toBe(BRINGING);
    expect(names(await mineRow(id))).not.toContain(name);
  }
  expect(asked).toEqual([
    { kind: "panel", id: "computers", ask: "bring" },
    { kind: "panel", id: "notes", ask: "bring" },
  ]);
});

test("the item's page brings the change in too, keeps the focus, and says why when nothing starts", async () => {
  const { asked, view } = startsBringing();
  await openMine(view);
  button(await mineRow("computers"), "computers").click();
  const own = await shown("[data-own-copy]");
  bridge.answer("inf:settings:share", { started: false, why: "could-not-start" });
  button(own, BRING_COMPUTERS).click();
  await expect.poll(() => own.textContent).toContain(m.communityBringFailed());
  expect(own.textContent).toContain("The shared copy has a change yours does not.");

  const again = startsBringing();
  bridge.answer("inf:settings:listings:copies", again.view);
  button(own, BRING_COMPUTERS).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => own.textContent).toContain(BRINGING);
  await expect.poll(() => own.contains(document.activeElement)).toBe(true);
  expect(names(own)).not.toContain(BRING_COMPUTERS);
  expect([asked, again.asked]).toEqual([[], [{ kind: "panel", id: "computers", ask: "bring" }]]);
  await userEvent.keyboard("{Escape}");
});

test("Keep to myself answers the state its line showed without reading GitHub again, and its place takes the focus", async () => {
  const before = copies().length;
  let items = [shared("computers", { stands: "yours", yours: YOURS })];
  await openMine(() => ({ items, unmatched: [] }));
  const asked: CopyChangeRequest[] = [];
  bridge.answer("inf:settings:listings:link", (request) => {
    asked.push(request);
    return { done: false, why: "changed" };
  });
  const keep = async () => button(await mineRow("computers"), "Keep to myself: computers");
  (await keep()).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(async () => (await mineRow("computers")).querySelector("[data-copy-error]")?.textContent)
    .toBe(m.communityCopyKeepMoved());

  bridge.answer("inf:settings:listings:link", (request) => {
    asked.push(request);
    items = [shared("computers", { stands: "in-step" })];
    return { done: true };
  });
  (await keep()).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(async () => line(await mineRow("computers"))).toBe("Shared as version 1.0.0.");
  expect(asked).toEqual([
    { act: "keep", item: { kind: "panel", id: "computers" }, seen: "state-1" },
    { act: "keep", item: { kind: "panel", id: "computers" }, seen: "state-1" },
  ]);
  await expect
    .poll(() => (document.activeElement as HTMLElement).dataset.mineStands)
    .toBe("shared");
  // Mine was drawn again after each press; only its opening asked GitHub.
  const drawn = copies().slice(before);
  expect(drawn.length).toBeGreaterThan(3);
  expect(drawn.filter(([fresh]) => fresh)).toHaveLength(1);
});

test("a shared copy that could not be read says why, and a proposed change links to GitHub", async () => {
  const items = [
    shared("reading", { stands: "unread", readAt: undefined }),
    shared("signed-out", { stands: "unread", failed: "signed-out", readAt: undefined }),
    shared("gone", { stands: "unread", failed: "gone" }),
    shared("own-unread", { stands: "unread" }),
    shared("own-unread-ahead", { stands: "unread", theirs: THEIRS }),
    shared("offline", { stands: "yours", yours: YOURS, failed: "unreachable" }),
    shared("asked", {
      stands: "in-step",
      proposed: { count: 1, url: "https://github.com/ana-r/computers/pull/7" },
    }),
  ];
  await openMine(() => ({ items, unmatched: [] }));
  for (const [id, stands, why] of [
    ["reading", "Shared as version 1.0.0.", "Reading the shared copy…"],
    ["signed-out", "Shared as version 1.0.0.", m.communityCopySignedOut()],
    ["gone", "Shared as version 1.0.0.", m.communityCopyGone()],
    ["own-unread", "Shared as version 1.0.0.", OWN_UNREAD],
    [
      "own-unread-ahead",
      "Shared as version 1.0.0. The shared copy has a change yours does not.",
      OWN_UNREAD,
    ],
    ["offline", "Shared as version 1.0.0. Yours has changed since.", m.communityCopyUnreachable()],
  ] as const) {
    const row = await mineRow(id);
    expect(line(row), id).toBe(stands);
    expect(row.querySelector("[data-copy-read]")?.textContent, id).toContain(why);
  }
  // A version starts from the shared copy, so a change there holds none back.
  const share = (id: string) => `Share a new version of ${id}`;
  expect(names(await mineRow("own-unread"))).toContain(share("own-unread"));
  expect(names(await mineRow("own-unread-ahead"))).toContain(share("own-unread-ahead"));
  // A read that worked before says how old it is.
  expect((await mineRow("offline")).textContent).toContain("Last read: ");
  expect((await mineRow("reading")).textContent).not.toContain("Last read: ");

  const proposed = (await mineRow("asked")).querySelector<HTMLElement>(
    "[data-copy-proposed] button",
  );
  proposed?.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => opened).toEqual(["https://github.com/ana-r/computers/pull/7"]);
});

test("a listing no item matches asks which it is, and the choice can be taken back", async () => {
  const plain: LinkedItem = {
    kind: "panel",
    id: "computers",
    name: "Computers",
    stands: "unshared",
  };
  const asking = {
    listing: "infinitary-panel-computers",
    kind: "panel" as const,
    name: "Computers for Infinitary",
    version: "1.0.0",
  };
  let view: CopiesView = { items: [plain], unmatched: [asking] };
  await openMine(() => view);
  const asked: CopyChangeRequest[] = [];
  let judge = () => {};
  const judged = new Promise<void>((done) => {
    judge = done;
  });
  bridge.answer("inf:settings:listings:link", async (request) => {
    asked.push(request);
    await judged;
    view =
      request.act === "match" && request.item !== null
        ? { items: [shared("computers", { stands: "in-step", chosen: true })], unmatched: [] }
        : { items: [plain], unmatched: [{ ...asking, none: true }] };
    return { done: true };
  });
  const id = "community-unmatched-panel-infinitary-panel-computers";
  const row = await shown(`[data-setting="${id}"]`);
  expect(line(row)).toBe("Shared as version 1.0.0. Which of your panels is it?");
  const picker = row.querySelector("select") as HTMLSelectElement;
  picker.focus();
  await userEvent.selectOptions(picker, "Computers");
  // Only the first mate's computer can judge a match, so the pick stays and says it is working
  // (primitives/predicted-changes.md, the working class).
  await expect.poll(() => row.querySelector("[data-working]")?.textContent).toBe("Working...");
  expect(picker.value).toBe("computers");
  expect(picker.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(picker);
  // Playwright never picks in an aria-disabled select, so the second pick goes to the element itself.
  picker.selectedIndex = picker.options.length - 1;
  expect(picker.selectedOptions[0]?.label).toBe("None of these");
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.poll(() => picker.value).toBe("computers");
  expect(asked).toHaveLength(1);
  judge();
  await expect.poll(async () => line(await mineRow("computers"))).toBe("Shared as version 1.0.0.");
  expect(document.querySelector(`[data-setting="${id}"]`)).toBeNull();

  button(await mineRow("computers"), "Unlink computers from its shared copy").click();
  await expect
    .poll(async () => line(await shown(`[data-setting="${id}"]`)))
    .toBe("Shared as version 1.0.0. None of your panels.");
  expect(asked).toEqual([
    { act: "match", listing: "infinitary-panel-computers", item: "computers" },
    { act: "match", listing: "infinitary-panel-computers", item: null },
  ]);
});

test("the item's page says the same, and an added copy of the person's own item says it is theirs", async () => {
  const items = [shared("computers", { stands: "yours", yours: YOURS })];
  await openMine(() => ({ items, unmatched: [] }));
  button(await mineRow("computers"), "computers").click();
  await shown('[data-community-item="infinitary-panel-computers"]');
  const own = await shown("[data-own-copy]");
  expect(own.textContent).toContain("Shared as version 1.0.0. Yours has changed since.");
  button(own, "What changed in computers").click();
  await expect.poll(() => own.textContent).toContain("The computers panel shows battery level.");
  await userEvent.keyboard("{Escape}");

  bridge.answer("inf:settings:added-panels:get", [
    {
      title: "Computers",
      added: {
        id: LISTED.id,
        author: "ana-r",
        source: "https://github.com/ana-r/computers/computers",
        version: "1.0.0",
        commit: "d".repeat(40),
      },
    },
  ]);
  bridge.push("inf:settings:added:changed", {});
  await userEvent.click(page.getByRole("tab", { name: "Added", exact: true }));
  const added = await shown(`[data-setting="community-added-${LISTED.id}"]`);
  await expect
    .poll(() => added.querySelector("[data-added-own]")?.textContent)
    .toBe("This is the shared copy of your own computers, so you can remove it.");
  button(added, "Remove Computers");
});

test("a first mate's computer from before linked copies still lists what the person made", async () => {
  await openMine(() => ({ items: [], unmatched: [] }));
  bridge.answer("inf:settings:listings:mine", [
    { kind: "panel", id: "computers", name: "Computers", stands: "shared", version: "1.0.0" },
  ]);
  const asked = copies().length;
  const view: ThisMac = {
    role: "view",
    deviceId: "air",
    name: "Mac mini",
    address: "192.168.1.20",
    joinedAt: Date.now() - HOUR,
    contact: "in-reach",
    readOnly: null,
    heardAt: Date.now(),
    caughtUp: 0,
  };
  bridge.push("inf:devices:this-mac", view);
  await userEvent.click(page.getByRole("tab", { name: "Find", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Mine", exact: true }));
  await expect.poll(async () => line(await mineRow("computers"))).toBe("Shared as version 1.0.0.");
  expect(copies()).toHaveLength(asked);

  // One that links copies, but whose new versions start from the person's own, could undo the shared one's change.
  const items = [shared("notes", { stands: "both", yours: YOURS, theirs: THEIRS })];
  bridge.answer("inf:settings:listings:copies", () => ({ items, unmatched: [] }));
  const share = "Share a new version of notes";
  const offers = async () =>
    names(await mineRow("notes")).filter((one) => one === share || one === BOTH_NOTES);
  bridge.push("inf:devices:this-mac", { ...view, linksCopies: true });
  await userEvent.click(page.getByRole("tab", { name: "Find", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Mine", exact: true }));
  await expect.poll(offers).toEqual([]);
  bridge.push("inf:devices:this-mac", { ...view, linksCopies: true, versionsKeepGitHub: true });
  await expect.poll(offers).toEqual([share]);
  bridge.push("inf:devices:this-mac", {
    ...view,
    linksCopies: true,
    versionsKeepGitHub: true,
    bringsShared: true,
  });
  await expect.poll(offers).toEqual([BOTH_NOTES]);
});
