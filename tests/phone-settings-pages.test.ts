import { createHash } from "node:crypto";
import vm from "node:vm";
import { computeNextFire } from "@core/orchestrator/scheduleTimes";
import type { AutomationList } from "@shared/automation";
import type { MineItem, ShareStart } from "@shared/listingShare";
import type { ListedAddAnswer, ListedAsk, ListedFound, ListedLook } from "@shared/listings";
import type { RunbookView } from "@shared/runbooks";
import { expect, test, vi } from "vitest";
import { phoneFile } from "./helpers/phoneFiles";
import { startPhoneHome } from "./helpers/phoneHome";
import {
  morningSpec,
  PHONE_ADDED_RUNBOOK,
  PHONE_MADE,
  PHONE_PROJECT_RUNBOOKS,
  PHONE_SETTINGS_ACCOUNTS,
  PHONE_SETTINGS_PROJECTS,
  PHONE_SHARED,
  RECAP_SKILL,
} from "./helpers/phoneSettings";
import { scratchDir } from "./helpers/scratchDirs";

// INF-3563 puts Intelligence, Automation, Usage, Projects and Runbooks in the phone's Settings, each
// saying what the computer holds in the computer's own words: the phone reads the computer's answers
// and hands them to one script built from the computer's own row rules (docs/ios.md, "Settings pages
// in the computer's words"). This file owns that composition: the answers a paired phone may ask for,
// as they travel, become the pages the plan describes.
// Fixture: the phone check's own stand-in computer (tests/helpers/phoneSettings.ts), every answer read
// as a paired phone reads it, over the published contract, so an answer a phone may not ask refuses
// here. The script is the written file the phone ships, run with nothing but the language itself,
// as the phone runs it.
// Budget: one local TLS home with two small git folders and a paired client, and the first mate's turn
// on the reminder, which starts only after the inbox's fixed 3 s gathering window; the Mac's fastest
// of ten runs took 5.8 s and its slowest 10.0 s.
const HOME = "Test Mac mini";

// What this file reads of each page the script answers (src/renderer/src/settings/phonePages.ts owns the whole).
type Fact = { term: string; value: string; lines?: string[] };
type Choice = { value: string };
type PhoneIntelligence = {
  summary: string;
  groups: {
    rows: {
      id: string;
      signIn?: string;
      state?: { text: string };
      meters: { label: string; text: string; reset?: string; stale: boolean }[];
    }[];
  }[];
};
type PhoneAutomation = {
  summary: string;
  rules: {
    title: string;
    when: string;
    next: { term?: string; value: string };
    action?: { id: string };
  }[];
  pauseAll: { enabled: boolean };
};
type PhoneRule = {
  id: string;
  facts: Fact[];
  action?: { id: string };
  review?: { facts: Fact[] };
  history: { runs: { prompt: string }[] };
};
type PhoneUsage = {
  summary: string;
  empty?: unknown;
  readouts: { value: string }[];
  daily: { bars: unknown[] };
  where: { rows: { name: string; depth: number }[] };
};
type PhoneProjects = {
  summary: string;
  projects: {
    id: string;
    delivery: { choices: Choice[] };
    decisionCards?: { choices: (Choice & { label: string })[] };
  }[];
};
type PhoneRunbooks = {
  summary: string;
  groups: {
    label: string;
    books: {
      id: string;
      enabled: boolean;
      from?: string;
      notes?: string[];
      apply?: { commit: string; label: string };
    }[];
  }[];
};
type PhoneCommunity = {
  summary: string;
  sides?: { value: string; choices: { label: string }[] };
  find?: Record<
    "kinds" | "order",
    { value: string; choices: { value: string; label: string }[] } | undefined
  >;
  notice?: { text: string; retry?: string };
  none?: string;
  sections: {
    id: string;
    label: string;
    empty?: string;
    rows: {
      id: string;
      name: string;
      lines: string[];
      state?: string;
      error?: string;
      presses: { kind: string; label: string; name: string; ask?: { question: string } }[];
      facts?: string[];
      pictures?: { themes: { theme: string }[] };
      open?: PhoneOpen;
    }[];
    more?: { label: string; alone: boolean };
  }[];
  links?: { rows: { id: string; line: string; url: string }[] };
  item?: PhoneItem;
};
/** What a door of an item's page opens: a file of its look, or another item. */
type PhoneDoor = { name: string; line?: string; file?: string; open?: PhoneOpen };
type PhoneOpen = { id: string; kind: string; name: string; author?: string };
type PhoneItem = {
  name: string;
  by?: string;
  adds?: string;
  state?: string;
  presses: { kind: string }[];
  pictures?: { themes: { theme: string; sha256: string }[]; caption: string };
  notice?: { text: string; retry?: string };
  parts: {
    id: string;
    note?: string;
    facts: {
      id: string;
      term: string;
      lines?: string[];
      doors?: PhoneDoor[];
      link?: { label: string; url: string };
    }[];
  }[];
  report: { name: string; url: string };
  more?: { label: string; doors: PhoneDoor[] };
  back: string;
};

test("the phone's Settings pages say what the computer holds, in the computer's words", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  for (const name of ["INFINITARY_CONNECTION_LOOPBACK_PORT", "INFINITARY_DNS_SD"])
    vi.stubEnv(name, process.env[name]);
  const home = await startPhoneHome(scratchDir("infinitary-phone-settings-"), undefined, {
    settings: true,
  });
  try {
    const context = vm.createContext({});
    vm.runInContext(phoneFile("ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"), context);
    const build = vm.runInContext("PhoneSettingsWords.page", context) as (
      name: string,
      input: string,
    ) => string;
    const page = <Page>(name: string, input: unknown) =>
      JSON.parse(build(name, JSON.stringify(input))) as Page;

    const pages = await home.asPhone(async (ask) => {
      const read = async <Value = unknown>(channel: string, args: unknown[] = []) => {
        const line = await ask(channel, args);
        if (line.ok !== true) throw new Error(`${channel}: ${JSON.stringify(line)}`);
        return line.value as Value;
      };
      const now = Date.now();
      const list = await read<AutomationList>("inf:automation:list");
      const projects = await read("inf:projects:list");
      const books = await read<RunbookView[]>("inf:settings:runbooks:get");
      const usage = await read("inf:usage:summary", [{ period: "30d", scope: "all" }]);
      const rules: Record<string, PhoneRule> = {};
      for (const rule of list.rules) {
        const { dates } = await read<{ dates: number[] }>("inf:automation:preview", [rule.spec]);
        rules[rule.name ?? rule.id] = page<PhoneRule>("automationRule", {
          rule,
          dates,
          runs: await read("inf:automation:history", [rule.id]),
          projects,
          integrations: null,
          home: HOME,
          now,
        });
      }
      // Community, as the phone asks it: the list once the page is opened, Add on two of its items, what
      // was added, and what the person made with a press on two of it.
      const find = (ask: ListedAsk) => read<ListedFound>("inf:settings:listings:find", [ask]);
      const opened = await find({ words: "", each: true, read: "newest" });
      const first = await find({ words: "", kind: "runbook" });
      const found = {
        opened,
        clock: await find({ words: "tokyo CLOCK", each: true }),
        none: await find({ words: "abacus", each: true }),
        first,
        second: await find({ words: "", kind: "runbook", after: first.next }),
        added: await find({ words: "", each: true, order: "added" }),
      };
      const look = (id: string) => read<ListedLook>("inf:settings:listings:look", [id]);
      const looks = {
        recap: await look(PHONE_SHARED.recap),
        clock: await look(PHONE_SHARED.clock),
      };
      const pictured = opened.rows.find((row) => row.id === PHONE_SHARED.clock)?.pictures ?? [];
      const picture = (sha256: string | undefined) =>
        read<{ png: string | null }>("inf:settings:listings:picture", [
          { id: PHONE_SHARED.clock, sha256 },
        ]);
      const drawn = {
        light: (await picture(pictured.find((one) => one.theme === "light")?.sha256)).png,
        other: (await picture("0".repeat(64))).png,
      };
      const { starred } = await read<{ starred: boolean }>("inf:star:get");
      const lost = await read<ListedAddAnswer>("inf:settings:listings:add", [PHONE_SHARED.lost]);
      const recap = await read<ListedAddAnswer>("inf:settings:listings:add", [PHONE_SHARED.recap]);
      const cards = await read<{ id: string; title: string }[]>("inf:cards:list");
      const panels = await read("inf:settings:added-panels:get");
      const mine = await read<MineItem[]>("inf:settings:listings:mine");
      const started = [
        await read<ShareStart>("inf:settings:share", [
          { kind: "runbook", id: PHONE_MADE.unshared.id },
        ]),
        await read<ShareStart>("inf:settings:share", [
          { kind: "runbook", id: PHONE_MADE.shared.id, ask: "take-back" },
        ]),
      ];
      const sharing = await read<MineItem[]>("inf:settings:listings:mine");
      const community = (change: Record<string, unknown>) =>
        page<PhoneCommunity>("community", {
          side: "find",
          reach: { find: "ready", own: "ready", items: "ready" },
          item: null,
          asking: false,
          failed: { find: false, added: false, mine: false },
          question: { words: "" },
          answered: { question: { words: "" }, pages: [opened] },
          runbooks: books,
          panels,
          mine,
          said: {},
          starred,
          home: HOME,
          now,
          ...change,
        });
      return {
        books,
        rules,
        usage,
        community,
        found,
        looks,
        drawn,
        lost,
        recap,
        cards,
        started,
        sharing,
        intelligence: page<PhoneIntelligence>("intelligence", {
          accounts: await read("inf:accounts:list"),
          snapshot: await read("inf:quota:snapshot"),
          providers: await read("inf:auth:providers"),
          devices: [],
          firstmateAccount: await read("inf:settings:firstmate-account:get"),
          home: HOME,
          now,
        }),
        automation: page<PhoneAutomation>("automation", { list, home: HOME }),
        tokens: page<PhoneUsage>("usage", { summary: usage, unit: "tokens", home: HOME }),
        dollars: page<PhoneUsage>("usage", { summary: usage, unit: "usd", home: HOME }),
        projects: page<PhoneProjects>("projects", {
          repos: await read("inf:repos:list"),
          projects,
          folder: (await read<{ path: string }>("inf:repos:folder")).path,
          devices: null,
          home: HOME,
        }),
        runbooks: page<PhoneRunbooks>("runbooks", { books, home: HOME }),
      };
    });

    const { intelligence } = pages;
    expect(intelligence.summary).toBe("4 accounts\u20031 needs a sign-in");
    expect(intelligence.groups).toHaveLength(1);
    const [personal, work, team, metered] = intelligence.groups[0]?.rows ?? [];
    expect([personal?.id, work?.id, team?.id, metered?.id]).toEqual(
      Object.values(PHONE_SETTINGS_ACCOUNTS),
    );
    expect(personal).toMatchObject({
      provider: "Codex",
      name: "Personal",
      sub: "Plus\u2003ada@example.com",
      dot: "ok",
      verdict: { tone: "ok" },
    });
    expect(personal?.meters.map(({ label, text, reset }) => [label, text, reset])).toEqual([
      ["session", "74%", "resets in 2h"],
      ["weekly", "62%", "resets in 3d"],
    ]);
    expect(personal?.signIn).toBeUndefined();
    expect(work).toMatchObject({ name: "Work", dot: "danger", meters: [] });
    expect(work?.signIn).toBe(`Sign in on ${HOME}.`);
    expect(team).toMatchObject({ provider: "Grok", dot: "warn", verdict: { tone: "warn" } });
    expect(team?.meters).toMatchObject([{ text: "57%", stale: true }]);
    // INF-10022: a pay-per-use account with no allowance reader says its month, its replies with no price counted.
    expect(metered?.state?.text).toBe(
      "API key set, Infinitary doesn't read the allowance for this provider. About $0.0036 this month, estimated\u20031 reply had no price",
    );

    // Automation: each rule's state and the one thing the phone may do to it.
    const { automation, rules } = pages;
    expect(automation.summary).toBe("1 active\u20031 paused");
    expect(automation.rules.map((rule) => [rule.title, rule.action?.id])).toEqual([
      ["Morning summary", "pause"],
      ["Check for outdated packages", "resume"],
      ["Friday wrap-up", "review"],
      ["Release notes reminder", undefined],
    ]);
    // Each row says its schedule, then its next run under its term, or its state alone when it has none.
    expect(automation.rules.map((rule) => rule.when)).toEqual([
      "Every day at 8:00 AM",
      "Mondays at 9:30 AM",
      "Fridays at 4:00 PM",
      expect.stringMatching(/^Once, /),
    ]);
    expect(automation.rules.map((rule) => rule.next)).toEqual([
      { term: "Next run", value: expect.stringMatching(/^\w+, \w+ \d+, /) },
      { value: "Paused" },
      { value: "Draft" },
      { value: "Done" },
    ]);
    expect(automation.pauseAll.enabled).toBe(true);
    const fact = (rule: PhoneRule | undefined, term: string) =>
      rule?.facts.find((one) => one.term === term)?.value;
    // A rule's project is named as the computer's Automation names it.
    expect(fact(rules["Morning summary"], "Project")).toBe("Website");
    // A rule that is on names its next run; one that is not leaves that to its state.
    expect(fact(rules["Morning summary"], "Next run")).toMatch(/^\w+, \w+ \d+, /);
    expect(fact(rules["Check for outdated packages"], "Next run")).toBeUndefined();
    // A draft turns on only after the computer's review: what it will do, and the next times it runs.
    const draft = rules["Friday wrap-up"];
    expect(draft?.action?.id).toBe("review");
    expect(draft?.review).toMatchObject({
      canTurnOn: true,
      save: { id: draft?.id, name: "Friday wrap-up", enable: true },
    });
    expect(draft?.review?.facts.find((one) => one.term === "Next runs")?.lines).toHaveLength(3);
    expect(rules["Morning summary"]?.review).toBeUndefined();
    // A rule that ran shows the run, with the prompt as the first mate got it.
    const [run] = rules["Release notes reminder"]?.history.runs ?? [];
    expect(rules["Release notes reminder"]?.history.runs).toHaveLength(1);
    expect(run?.prompt).toMatch(
      /^Remind me to send the release notes\. It is \w+, \w+ \d+, \d{4} /,
    );
    // A rule that ran once names that one time in its prompt, with nothing left to fill in.
    expect(fact(rules["Release notes reminder"], "Your first mate gets")).toBe(run?.prompt);
    expect(rules["Morning summary"]?.history.runs).toEqual([]);

    const { tokens, dollars } = pages;
    // Three models: the two the fixture booked, and the first mate's own, booked with no tokens by
    // its turn on the reminder, which fails on the invented sign-in and ends before the phone reads.
    expect(tokens.readouts.map((readout) => readout.value)).toEqual(["19.00M", "8", "3"]);
    expect(dollars.readouts[0]?.value).toBe("$29.54");
    expect(tokens.empty).toBeUndefined();
    expect(tokens.daily.bars).toHaveLength(30);
    expect(tokens.where.rows.filter((row) => row.depth === 0).map((row) => row.name)).toEqual([
      "First mate",
      "Field notes",
      "Website",
      "Other work",
    ]);

    // Projects: each project's standing choices; one that lives only on the computer merges there.
    const { projects } = pages;
    expect(projects.summary).toBe("2 projects");
    const project = (id: string) => projects.projects.find((one) => one.id === id);
    expect(project(PHONE_SETTINGS_PROJECTS.website)).toMatchObject({
      name: "Website",
      delivery: { value: "direct-pr" },
      asks: { asksFirst: true, fixed: false },
      // Every project starts at Ask me (the approved plan for issue #287).
      decisionCards: { value: "ask" },
      // On until a person turns it off, its tooltip saying both (the approved plan for issue #1391).
      mergeNotes: {
        title: "Show a note when work merges on its own",
        info: "On, work that merges on its own leaves you a note about what changed. Off, it leaves none: the merge shows in Activity and on its task. Anything that fails or needs you comes as a card either way.",
        on: true,
      },
      rigor: { value: "standard" },
      cost: { value: "follow" },
    });
    expect(
      project(PHONE_SETTINGS_PROJECTS.website)?.decisionCards?.choices.map(
        (choice) => choice.label,
      ),
    ).toEqual(["Ask me", "Recommend defaults", "Decide automatically"]);
    expect(
      project(PHONE_SETTINGS_PROJECTS.website)?.delivery.choices.map((choice) => choice.value),
    ).toEqual(["local-only", "direct-pr"]);
    expect(
      project(PHONE_SETTINGS_PROJECTS.app)?.delivery.choices.map((choice) => choice.value),
    ).toEqual(["local-only"]);

    const { runbooks, books } = pages;
    expect(books.length).toBeGreaterThan(0);
    expect(
      runbooks.groups.flatMap((group) => group.books.map((book) => [book.id, book.enabled])),
    ).toEqual(books.map((book) => [book.id, book.enabled]));
    const on = books.filter((book) => book.enabled).length;
    expect(runbooks.summary).toContain(`${on} on`);
    // INF-14675's approved plan, part 1, done-when 7: a project's own runbooks are a group of their
    // own, each naming its repository and commit, and one whose change waits carries Apply at it.
    const waiting = books.find((book) => book.id === PHONE_PROJECT_RUNBOOKS.release)?.project;
    const commit = waiting?.waiting?.commit ?? "";
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(runbooks.groups.at(-1)?.label).toBe("From your projects: Website");
    const [release, review] = runbooks.groups.at(-1)?.books ?? [];
    expect(release).toMatchObject({
      id: PHONE_PROJECT_RUNBOOKS.release,
      enabled: true,
      from: `From Website at ${waiting?.commit?.slice(0, 7)}`,
      notes: [
        `Its folder changed at ${commit.slice(0, 7)} in a change you did not merge. The version you added serves until you apply this change.`,
        ".infinitary/runbooks/release/crew.md changed",
        // Apply on the phone serves this text, so the phone shows it, as the desktop does.
        "Before\nTag each release from main.\n",
        "After\nTag each release from main after its checks pass.\n",
      ],
      apply: { commit, label: "Apply" },
    });
    expect(review).toMatchObject({ id: PHONE_PROJECT_RUNBOOKS.review, enabled: false });
    expect(review).not.toHaveProperty("apply");

    // INF-17153's approved plan, "Community on the phone apps", in the sides its tabs' approved plan
    // asks for: "Yes, Find, Added and Mine on both apps."
    const { community, found, lost, recap, cards, started, sharing } = pages;
    const open = community({});
    expect(open.summary).toBe("Runbooks and panels people share");
    expect(open.sides?.choices.map((one) => one.label)).toEqual(["Find", "Added", "Mine"]);
    expect(open.notice).toBeUndefined();
    const names = (from: PhoneCommunity) =>
      from.sections.map((one) => one.rows.map((row) => row.name));
    // Newest first, runbooks over panels, a few of each and one kind at a time behind the rest.
    const [listedBooks, listedPanels] = open.sections;
    expect(listedBooks?.rows[0]).toEqual({
      id: PHONE_SHARED.recap,
      name: "Evening recap",
      lines: ["by ana-r\u2003v1.0.0", "Gathers what each task did today into one evening note."],
      facts: ["20 adds", "1 skill", "1 card part"],
      open: { id: PHONE_SHARED.recap, kind: "runbook", name: "Evening recap", author: "ana-r" },
      presses: [
        {
          kind: "add",
          id: PHONE_SHARED.recap,
          item: "runbook",
          label: "Add",
          name: "Add Evening recap",
        },
      ],
    });
    expect(listedBooks?.rows.slice(1, 3)).toMatchObject([
      {
        id: PHONE_ADDED_RUNBOOK,
        presses: [{ kind: "update", name: "Update Standup notes to version 1.1.0" }],
      },
      { id: PHONE_MADE.shared.id, state: "Mine", presses: [] },
    ]);
    expect(names(open)[1]?.slice(0, 2).sort()).toEqual(["Tokyo clock", "World clocks"]);
    expect(open.find?.kinds?.choices.map((one) => one.value)).toEqual(["all", "runbook", "panel"]);
    expect([listedBooks?.rows.length, listedBooks?.more, listedPanels?.more?.alone]).toEqual([
      6,
      { label: "Show all 27 runbooks", alone: true },
      true,
    ]);
    // One kind alone goes on twenty rows at a time.
    const kind = { words: "", kind: "runbook" };
    const alone = (...answers: ListedFound[]) =>
      community({ question: kind, answered: { question: kind, pages: answers } }).sections;
    expect(alone(found.first)).toMatchObject([{ id: "runbook", more: { alone: false } }]);
    expect(alone(found.first)[0]?.rows).toHaveLength(20);
    const all = alone(found.first, found.second);
    expect(new Set(all[0]?.rows.map((row) => row.id)).size).toBe(27);
    expect(all[0]?.more).toBeUndefined();
    expect(open.links?.rows.map((row) => [row.id, new URL(row.url).host])).toEqual([
      ["github", "github.com"],
      ["discord", "discord.gg"],
      ["x", "x.com"],
    ]);
    const asked = (words: string, answer: ListedFound) =>
      community({ question: { words }, answered: { question: { words }, pages: [answer] } });
    expect(names(asked("tokyo CLOCK", found.clock)).flat()[0]).toBe("Tokyo clock");
    expect(asked("abacus", found.none)).toMatchObject({
      none: "Nothing shared matches “abacus”.",
      sections: [],
    });
    // Add puts up the consent card the first mate's computer raises, and adds nothing itself.
    const card = recap.state === "asking" ? recap.cardId : undefined;
    expect(cards.find((one) => one.id === card)?.title).toBe("Add Evening recap?");
    expect(lost).toEqual({ state: "refused", why: "unfetched" });
    const refused = community({ said: { [PHONE_SHARED.lost]: { kind: "add", answer: lost } } });
    expect(refused.sections[1]?.rows.find((row) => row.id === PHONE_SHARED.lost)?.error).toBe(
      "Its files could not be fetched. Try again later.",
    );

    // "Added shows each added item with Update, Turn back on and Remove."
    const added = community({ side: "added" });
    expect(added.links).toBeUndefined();
    expect(added.sections).toMatchObject([
      {
        id: "runbook",
        rows: [{ id: `added-runbook-${PHONE_ADDED_RUNBOOK}`, name: "Standup notes" }],
      },
      { id: "panel", empty: "You added no panels yet.", rows: [] },
    ]);
    const kinds = (from: PhoneCommunity) =>
      from.sections.flatMap((one) => one.rows.map((row) => row.presses.map((press) => press.kind)));
    expect(kinds(added)).toEqual([["update", "remove"]]);
    expect(added.sections[0]?.rows[0]?.presses[1]?.ask?.question).toContain("Standup notes");
    const standup = pages.books.find((book) => book.id === PHONE_ADDED_RUNBOOK);
    const stopped = community({
      side: "added",
      runbooks: [{ ...standup, added: { ...standup?.added, withdrawn: "harmful", stopped: true } }],
    });
    expect(kinds(stopped)).toEqual([["turn-on", "remove"]]);
    expect(stopped.sections[0]?.rows[0]?.error).toContain("withdrawn from Community as harmful");

    // "Mine shows what the person made and how it is shared", each state in the computer's own words.
    const made = (from: PhoneCommunity) =>
      Object.fromEntries(
        from.sections.flatMap((one) =>
          one.rows.map((row) => [
            row.name,
            [...row.lines, ...row.presses.map((press) => press.label)],
          ]),
        ),
      );
    const own = community({ side: "mine" });
    expect(made(own)).toEqual({
      "Release checklist": [
        "Shared as version 1.1.0, added 30 times.",
        "Share new version",
        "Take back",
      ],
      "Weekly budget": ["Not shared.", "Share"],
      "Trip planner": [
        "You took it back. People who added it keep their copy.",
        "Share new version",
      ],
      "Garden log": [
        "Its files are gone from your repository, so Community no longer offers it.",
        "Share new version",
      ],
      "Inbox sweeper": ["Withdrawn from Community as harmful."],
    });
    expect(own.sections[1]).toMatchObject({
      id: "panel",
      empty: "You made no panels yet. Ask the first mate to make one.",
    });
    // A press starts the computer's own share task, which the row then says is open.
    expect(started).toMatchObject([{ started: true }, { started: true }]);
    expect(made(community({ side: "mine", mine: sharing }))).toMatchObject({
      "Release checklist": ["Being taken back. A card asks you before anything changes."],
      "Weekly budget": ["Being shared. A card asks you before anything is public."],
    });
    const unsure = { kind: "runbook", ...PHONE_MADE.shared, stands: "signed-out" };
    expect(made(community({ side: "mine", mine: [unsure] }))["Release checklist"]).toEqual([
      "Sign in to GitHub in Settings to see whether it is shared.",
      "Share",
    ]);
    const off = {
      kind: "share",
      answer: { started: false, why: "runbook-off" },
    };
    const budget = `mine-runbook-${PHONE_MADE.unshared.id}`;
    const answered = community({ side: "mine", said: { [budget]: off } }).sections[0]?.rows;
    expect(answered?.find((row) => row.id === budget)?.error).toBe(
      "Turn on the Share runbook in Settings, then try again.",
    );

    // The links need no computer: they stand with nothing read, whatever is between the phone and the list.
    const unread = { answered: null, runbooks: null, panels: null, mine: null };
    for (const [reach, says] of [
      ["away", `${HOME} is out of reach. What people share shows once it is back.`],
      ["older", `Update Infinitary on ${HOME} to see what people share.`],
      ["sample", undefined],
    ] as const) {
      const bare = community({ ...unread, reach: { find: reach, own: reach, items: reach } });
      expect(bare.links, reach).toEqual(open.links);
      expect(bare.notice?.text, reach).toBe(says);
      expect(names(bare).flat(), reach).toEqual([]);
    }
    // "A computer too old to answer says so in place of the rows", which one that has Find may be for the others.
    for (const side of ["added", "mine"]) {
      const older = community({
        ...unread,
        side,
        reach: { find: "ready", own: "older", items: "older" },
      });
      expect(older.notice, side).toEqual({
        text: `Update Infinitary on ${HOME} to see what you added and made.`,
      });
      expect(older.sections, side).toEqual([]);
      const away = { find: "away", own: "away", items: "away" };
      expect(community({ ...unread, side, reach: away }), side).toMatchObject({
        notice: {
          text: `${HOME} is out of reach. What you added and made shows once it is back.`,
        },
        sections: [],
      });
      // Out of reach, what was read stays and the page says why nothing can be changed.
      const kept = community({ side, reach: away });
      expect(names(kept), side).toEqual(names(community({ side })));
      expect(kept.notice, side).toEqual({
        text: `${HOME} is out of reach, so nothing can be changed now.`,
      });
    }
    const away = community({ reach: { find: "away", own: "away", items: "away" } });
    expect(names(away)).toEqual(names(open));
    expect(away.notice).toEqual({
      text: `${HOME} is out of reach, so nothing can be added now.`,
    });

    // INF-19745's approved plan: "sort by installs or downloads (privacy-safe) in addition to sorting by
    // newest", "each panel should have a preview image" and "each runbook should show what's in it". INF-19771
    // gives the phones the same: Find's order opening on Newest, and each item on its own page.
    const { looks, drawn } = pages;
    expect(open.find?.order).toMatchObject({
      value: "newest",
      choices: [{ label: "Newest" }, { label: "Most added" }, { label: "Recently updated" }],
    });
    const most = { words: "", order: "added" };
    const mostAdded = community({
      question: most,
      answered: { question: most, pages: [found.added] },
    });
    expect(mostAdded.find?.order?.value).toBe("added");
    expect(mostAdded.sections.map((one) => one.rows[0]?.name)).toEqual([
      "Standup notes",
      "Tokyo clock",
    ]);
    // While words are typed the best match stands where Newest does.
    expect(asked("tokyo CLOCK", found.clock).find?.order?.choices[0]?.label).toBe("Best match");

    const itemOf = (opened: PhoneOpen, look: unknown, change: Record<string, unknown> = {}) => {
      const { item } = community({ item: { opened, look }, ...change });
      if (!item) throw new Error(`No page for ${opened.id}`);
      return item;
    };
    const row = (id: string) =>
      open.sections.flatMap((one) => one.rows).find((one) => one.id === id)?.open as PhoneOpen;
    const factsOf = (item: PhoneItem, part: string) =>
      Object.fromEntries(
        item.parts
          .filter((one) => one.id === part)
          .flatMap((one) => one.facts.map((fact) => [fact.id, fact])),
      );
    const book = itemOf(row(PHONE_SHARED.recap), looks.recap);
    expect(book).toMatchObject({
      name: "Evening recap",
      by: "by ana-r",
      adds: "20 adds",
      presses: [{ kind: "add" }],
      report: { name: "Report Evening recap" },
      back: "Find",
    });
    expect(book.notice).toBeUndefined();
    // "it opens on its own page with ... each skill with its line and text, card parts, ... every file".
    const inside = factsOf(book, "inside");
    expect(inside.guide?.lines).toEqual(["When the day's tasks are done."]);
    expect(inside.skills?.doors).toMatchObject([
      { name: RECAP_SKILL.name, line: RECAP_SKILL.line },
    ]);
    expect(inside.parts?.doors).toMatchObject([{ file: "parts/recap.html" }]);
    const texts = looks.recap.state === "runbook" ? looks.recap.files : [];
    const opens = [inside.skills, inside.parts, inside.files].flatMap((one) => one?.doors ?? []);
    for (const door of opens)
      expect(texts.find((file) => file.name === door.file)?.text, door.file).toBeTruthy();
    const skill = texts.find((file) => file.name === inside.skills?.doors?.[0]?.file);
    expect(skill?.text).toContain(RECAP_SKILL.text);
    expect(opens.map((door) => door.file)).toContain("guide.md");
    const about = factsOf(book, "about");
    expect(about.adds?.lines).toEqual(["20, 10 of them in the last 30 days"]);
    expect(about.versions?.lines?.[0]).toContain("1.0.0");
    // INF-21958's approved plan: a version's note is "shown on the item's page", the phone's too.
    const noted = structuredClone(looks.recap);
    const [newest] = noted.about?.versions ?? [];
    if (newest) newest.note = "Asks about tomorrow first.";
    expect(factsOf(itemOf(row(PHONE_SHARED.recap), noted), "about").versions?.lines?.[0]).toMatch(
      /1\.0\.0.*\nAsks about tomorrow first\.$/,
    );
    expect(new URL(about.repository?.link?.url ?? "").host).toBe("github.com");
    // "More by the same person", each opening its own page in this one's place.
    expect(book.more?.label).toBe("More by ana-r");
    expect(book.more?.doors.map((door) => door.open?.id)).not.toContain(PHONE_SHARED.recap);

    const panel = itemOf(row(PHONE_SHARED.clock), looks.clock);
    expect(panel.pictures?.themes.map((one) => one.theme).sort()).toEqual(["dark", "light"]);
    expect(panel.pictures?.caption).toBeTruthy();
    expect(Object.keys(factsOf(panel, "inside")).length).toBeGreaterThan(0);
    // The computer hands over only bytes whose fingerprint is the one listed.
    const listedLight = panel.pictures?.themes.find((one) => one.theme === "light")?.sha256;
    expect(
      createHash("sha256")
        .update(Buffer.from(drawn.light ?? "", "base64"))
        .digest("hex"),
    ).toBe(listedLight);
    expect(drawn.other).toBeNull();
    // A panel shared before pictures stands as a tile with none.
    expect(
      listedPanels?.rows.find((one) => one.id === PHONE_SHARED.lost)?.pictures?.themes,
    ).toEqual([]);

    // "A computer too old to answer says so in place of the page", which still names, adds and reports the item.
    const older = itemOf(row(PHONE_SHARED.recap), null, {
      reach: { find: "ready", own: "ready", items: "older" },
    });
    expect(older).toMatchObject({
      name: "Evening recap",
      notice: { text: `Update Infinitary on ${HOME} to see what is in it.` },
      presses: [{ kind: "add" }],
      report: { name: "Report Evening recap" },
    });
    expect(older.parts.map((one) => one.id)).toEqual(["about"]);
    const out = { find: "away", own: "away", items: "away" };
    expect(itemOf(row(PHONE_SHARED.recap), null, { reach: out }).notice?.text).toContain(HOME);
    // What was read stays out of reach, under why nothing can be changed.
    expect(itemOf(row(PHONE_SHARED.recap), looks.recap, { reach: out }).parts).toEqual(book.parts);
    const failed = { state: "refused", why: "unfetched" };
    expect(itemOf(row(PHONE_SHARED.recap), failed).notice?.retry).toBe("Try again");
    // One taken off the list since leaves nothing to add or read.
    const gone = itemOf(row(PHONE_SHARED.recap), { state: "refused", why: "withdrawn" });
    expect([gone.presses, gone.parts.filter((one) => one.id === "inside")]).toEqual([[], []]);
    // The same page opens from Added and Mine, whose Back names them.
    const [ownAdded] = added.sections[0]?.rows ?? [];
    expect(ownAdded?.open?.id).toBe(PHONE_ADDED_RUNBOOK);
    const fromAdded = itemOf(ownAdded?.open as PhoneOpen, null, { side: "added", reach: out });
    expect(fromAdded.back).toBe("Added");
    // "Report is on every item's page", one whose computer answers nothing of it included.
    expect(fromAdded.report.url).toContain(`listing=${PHONE_ADDED_RUNBOOK}&version=1.0.0`);
    const mineOpen = own.sections[0]?.rows.filter((one) => one.open).map((one) => one.name);
    expect(mineOpen).toContain("Release checklist");
    expect(mineOpen).not.toContain("Weekly budget");
    // INF-21991's goal: a panel shared under another name (computers, listed as infinitary-panel-computers)
    // is shown as shared, so its page is the one the list holds under that name.
    const renamed = sharing.map((one) =>
      one.id === PHONE_MADE.shared.id ? { ...one, listing: "infinitary-panel-computers" } : one,
    );
    const [renamedRow] = community({ side: "mine", mine: renamed })
      .sections.flatMap((one) => one.rows ?? [])
      .filter((one) => one.name === PHONE_MADE.shared.name);
    expect(renamedRow?.open?.id).toBe("infinitary-panel-computers");

    // INF-17593's goal: in Arabic the app's own lines read right to left even when they open with a
    // Latin word. iOS gives a line the direction of its first letter, here the M of 19.00M, so the
    // script leads the line with a right-to-left mark; a figure with no Arabic in it takes none.
    vm.runInContext('PhoneSettingsWords.language("ar")', context);
    const arabic = page<PhoneUsage>("usage", { summary: pages.usage, unit: "tokens", home: HOME });
    expect(arabic.summary).toBe("\u200F19.00M رمز\u2003آخر 30 يومًا");
    expect(arabic.readouts[0]?.value).toBe("19.00M");
  } finally {
    await home.close();
    vi.unstubAllEnvs();
  }
}, 20_000);

test("the Morning summary's next run is at least three hours off, whenever the home starts", () => {
  const HOUR = 3_600_000;
  // A winter and a summer day, so Los Angeles' daylight saving time is covered, every five minutes.
  for (const day of [Date.UTC(2026, 11, 26), Date.UTC(2027, 6, 1)]) {
    for (let now = day; now < day + 24 * HOUR; now += 5 * 60_000) {
      const spec = morningSpec(now);
      expect(spec).toMatchObject({ hour: 8, minute: 0 });
      expect(computeNextFire(spec, now) - now, new Date(now).toISOString()).toBeGreaterThanOrEqual(
        3 * HOUR,
      );
    }
  }
});
