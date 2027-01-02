import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import type { HomeLinkOptions, HomeLinkState } from "@core/devices/homeLink";
import { JoinedHome } from "@core/devices/joinedHome";
import { saveAllIntoDownloads, saveIntoDownloads } from "@core/files/downloadsSave";
import { keepCardFiles } from "@core/pi/cardFiles";
import { ROWS_DECISION_TASK } from "@core/secrets/approvals";
import type { MacApproverHost } from "@core/secrets/approverKey";
import type { UpdateChecker } from "@core/update/updateChecker";
import { CARD_FILE_PIECE_BYTES, type CardFile } from "@shared/cardFiles";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { SECRET_MAC_WORDS, SECRETS_WORDS } from "@shared/secrets";
import { afterEach, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { expectBytesEqual } from "../../../tests/helpers/expectBytes";
import { movingBoxBytes } from "../../../tests/helpers/mp4Fixture";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { windowFileViews } from "../frames/fileViews";
import { bytesHash } from "../frames/frameMounts";
import { ViewBackend } from "./viewBackend";

// Found while reproducing outside report #212 (INF-8347): a window on
// another computer drew a Secrets use card it read at its start or after a
// reload with every answer the first mate's computer offers, Always allow
// included, and no line saying where to answer, until the next card push;
// docs/view.md says such a window offers only the answers it gives. Here the
// window's own list read goes through `ViewBackend.dispatch` with the real
// `MacApprover`; the other computer is a stand-in link and the approval key a
// disposable custody, so no Keychain or Touch ID is reached.

const HOME = "MacBook Pro";
const USE_CARD = "card-secrets-use-req-1";
const PASSES = {
  once: "allow-once:11111111-1111-4111-8111-111111111111",
  deny: "deny:22222222-2222-4222-8222-222222222222",
  always: "allow-always:33333333-3333-4333-8333-333333333333",
  task: "allow-task:44444444-4444-4444-8444-444444444444",
};

/** A use card as the first mate's computer raises it, every answer it offers there. */
const useCard: Card = {
  id: USE_CARD,
  author: "host",
  priority: 70,
  status: "ready",
  createdAt: 1,
  meta: "Deploy the site",
  title: "Give the Deploy token to sh?",
  body: "<p>Secret: Deploy token as KEY</p>",
  actions: [
    { id: PASSES.once, label: SECRETS_WORDS.once, default: true, variant: "primary" },
    { id: PASSES.deny, label: SECRETS_WORDS.deny, variant: "ghost" },
    { id: PASSES.always, label: SECRETS_WORDS.always, variant: "ghost" },
    { id: PASSES.task, label: SECRETS_WORDS.task, variant: "ghost" },
  ],
};

const notUsed = (action: keyof UpdateChecker) => () => {
  throw new Error(`The update checker's ${action} is not used by this test.`);
};
const unusedUpdates: UpdateChecker = {
  getStatus: notUsed("getStatus"),
  checkNow: notUsed("checkNow"),
  setChannel: notUsed("setChannel"),
  openReleasePage: notUsed("openReleasePage"),
  install: notUsed("install"),
  later: notUsed("later"),
};

const views: ViewBackend[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.dispose();
});

type Answers = (channel: string, args: unknown[]) => unknown;

/**
 * A window joined to a stand-in first mate's computer named `HOME`, which
 * answers each request with `answers`; `approver` is this computer's own
 * approval key, or none where it cannot keep one, and `workDir` the folder it
 * runs that first mate's work from, or none where it runs no work.
 */
function windowOf(answers: Answers, approver?: MacApproverHost, workDir?: string) {
  const asked: [string, unknown[]][] = [];
  const told: [string, unknown][] = [];
  let hear: HomeLinkOptions["onPush"] = () => {};
  let behind = false;
  /** The link says whether a push an answer went ahead of is still on its way. */
  let saysBehind: (now: boolean) => void = () => {};
  const view = new ViewBackend({
    joined: new JoinedHome(scratchDir("view-cards-")),
    record: {
      version: 1,
      grant: {
        at: "127.0.0.1:1",
        homeKey: "unused",
        deviceId: "view",
        kind: "view",
        key: "unused",
        cert: "unused",
      },
      name: null,
      joinedAt: 1,
    },
    broadcast: (channel, payload) => told.push([channel, payload]),
    notifications: { supported: () => false, focused: () => true, show: () => {} },
    onThisMac: () => {},
    onRemoved: () => {},
    updates: unusedUpdates,
    ...(approver ? { approver: () => approver } : {}),
    ...(workDir ? { workDir } : {}),
    link: (options) => {
      hear = options.onPush;
      const state = (): HomeLinkState => ({
        contact: "in-reach",
        access: "full",
        homeVersion: PROTOCOL_VERSION,
        homeChanges: [...CONTRACT_CHANGES.names],
        name: HOME,
        takesWork: null,
        onHomeMac: null,
        heardAt: null,
        removed: false,
        behind,
      });
      saysBehind = (now) => {
        behind = now;
        options.onState?.(state());
      };
      return {
        start: () => {},
        state,
        invoke: (async (channel: string, args: unknown[]) => {
          asked.push([channel, args]);
          return answers(channel, args);
        }) as never,
        leave: async () => true,
        close: () => {},
      };
    },
  });
  views.push(view);
  const cardsTold = () =>
    told.filter(([channel]) => channel === "inf:cards").map(([, cards]) => cards as Card[]);
  const push = (channel: string, payload: unknown) => hear(channel as never, payload, false);
  return { view, asked, told, push, cardsTold, saysBehind: (now: boolean) => saysBehind(now) };
}

const labels = (cards: unknown) =>
  (cards as Card[]).map((card) => card.actions.map((a) => a.label));

/** An approval key this computer keeps, and the home's answer that it holds it. */
function approvingKey() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = {
    device: randomUUID(),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
  const custody = disposableCustody();
  custody.slots.set("root", Buffer.from(JSON.stringify(key)));
  const host: MacApproverHost = {
    custody,
    authentication: { available: async () => true, confirm: async () => true },
  };
  const approvals = {
    availability: "available",
    home: "home-1",
    device: { label: "MacBook Air", generation: 1, key: key.publicKey },
    offered: true,
    asked: false,
    waiting: [],
    formats: [ROWS_DECISION_TASK],
  };
  return { host, approvals };
}

it("draws a use card read at the window's start with only Not now and where to answer, where this computer cannot approve", async () => {
  const { view, asked } = windowOf((channel) => {
    if (channel === "inf:cards:list") return [useCard];
    if (channel === "inf:secrets:approvals") return { waiting: [] };
    return {};
  });

  const listed = (await view.dispatch("inf:cards:list", [])) as Card[];
  expect(labels(listed)).toEqual([[SECRETS_WORDS.deny]]);
  expect(listed[0]?.body).toContain(SECRET_MAC_WORDS.cannotApprove(HOME));

  // A reload reads the list again and draws it the same way.
  expect(labels(await view.dispatch("inf:cards:list", []))).toEqual([[SECRETS_WORDS.deny]]);

  // An Allow pressed anyway is refused here with the same words, and never reaches the home.
  expect(await view.dispatch("inf:cards:act", [USE_CARD, PASSES.once, "card"] as never)).toEqual({
    refusal: SECRET_MAC_WORDS.cannotApprove(HOME),
  });
  expect(asked.filter(([channel]) => channel === "inf:cards:act")).toEqual([]);
});

it("redraws a use card read at the window's start with Only this time once it reads that this computer approves", async () => {
  const { host, approvals } = approvingKey();
  const { view, push, cardsTold } = windowOf((channel) => {
    if (channel === "inf:cards:list") return [useCard];
    if (channel === "inf:secrets:approvals") return approvals;
    return {};
  }, host);

  // Read before this computer's standing is: it offers no Allow yet.
  expect(labels(await view.dispatch("inf:cards:list", []))).toEqual([[SECRETS_WORDS.deny]]);

  // Its standing read, as at each welcome or Secrets change, redraws the cards the list gave.
  push("inf:secrets:changed", {});
  await vi.waitFor(() => expect(cardsTold().length).toBeGreaterThan(0));
  const redrawn = cardsTold().at(-1);
  expect(labels(redrawn)).toEqual([[SECRETS_WORDS.once, SECRETS_WORDS.deny, SECRETS_WORDS.task]]);
  expect(redrawn?.[0]?.body).toContain(SECRET_MAC_WORDS.saveOnHomeTask(HOME));

  // A list read once the standing is known draws the same answers at once.
  expect(labels(await view.dispatch("inf:cards:list", []))).toEqual([
    [SECRETS_WORDS.once, SECRETS_WORDS.deny, SECRETS_WORDS.task],
  ]);
});

it("keeps a push that overtook a list read as the cards it redraws", async () => {
  const { host, approvals } = approvingKey();
  let answerList: ((cards: Card[]) => void) | undefined;
  const { view, push, cardsTold } = windowOf((channel) => {
    if (channel === "inf:cards:list") return new Promise((resolve) => (answerList = resolve));
    if (channel === "inf:secrets:approvals") return approvals;
    return {};
  }, host);

  const reading = view.dispatch("inf:cards:list", []);
  await vi.waitFor(() => expect(answerList).toBeDefined());
  // The use is answered there while the read is out: the push says no card waits.
  push("inf:cards", []);
  answerList?.([useCard]);
  expect(labels(await reading)).toEqual([[SECRETS_WORDS.deny]]);

  const told = cardsTold().length;
  push("inf:secrets:changed", {});
  await vi.waitFor(() => expect(cardsTold().length).toBeGreaterThan(told));
  expect(cardsTold().at(-1)).toEqual([]);
});

// INF-23991: the approvals answer goes ahead of a list still on its way, and that list may take the pressed card down.
it("says an Allow's use is gone only once the list its approvals went ahead of has landed", async () => {
  const { host, approvals } = approvingKey();
  const window = windowOf((channel) => {
    if (channel !== "inf:secrets:approvals") return {};
    window.saysBehind(true);
    return approvals;
  }, host);
  window.push("inf:cards", [useCard]);

  const heard: unknown[] = [];
  const pressed = window.view
    .dispatch("inf:cards:act", [USE_CARD, PASSES.once, "card"] as never)
    .then((answer) => heard.push(answer));
  await vi.waitFor(() =>
    expect(window.asked.map(([channel]) => channel)).toContain("inf:secrets:approvals"),
  );
  await new Promise((resolve) => setImmediate(resolve));
  expect(heard).toEqual([]);
  window.push("inf:cards", []);
  heard.push("list");
  window.saysBehind(false);
  await pressed;
  expect(heard).toEqual(["list", { refusal: SECRET_MAC_WORDS.gone }]);
});

type Step = "read" | "answer" | "push-1" | "push-2" | "standing";

/** The cards each step that hears cards brings: the list read's answer, or a push. */
const HEARD = { answer: ["listed"], "push-1": [], "push-2": ["pushed-2"] } as const;

/** Every order of `steps` that keeps each pair in `kept` first, then second. */
function orders(steps: Step[], kept: [Step, Step][]): Step[][] {
  if (steps.length === 0) return [[]];
  return steps.flatMap((step, i) => {
    const rest = steps.filter((_, j) => j !== i);
    if (kept.some(([first, then]) => then === step && rest.includes(first))) return [];
    return orders(rest, kept).map((order) => [step, ...order]);
  });
}

/**
 * The rule, worked out from the order alone: at the standing change the
 * window redraws the newest cards it heard, a push as of its arrival and a
 * list answer as of when its read went out; nothing, before any came.
 */
function newestHeard(order: Step[]): string[] | undefined {
  let newest: { ids: readonly string[]; at: number } | undefined;
  for (const [at, step] of order.entries()) {
    if (step === "standing") return newest && [...newest.ids];
    if (step === "read") continue;
    const heard = { ids: HEARD[step], at: step === "answer" ? order.indexOf("read") : at };
    if (!newest || heard.at > newest.at) newest = heard;
  }
  throw new Error("Every order has a standing change.");
}

it("redraws the newest cards heard when this computer's standing changes, in every order of one list read, up to two pushes and the change", async () => {
  const cases = [0, 1, 2].flatMap((pushes) =>
    orders(
      ["read", "answer", "standing", ...(["push-1", "push-2"] as const).slice(0, pushes)],
      [
        ["read", "answer"],
        ["push-1", "push-2"],
      ],
    ),
  );
  expect(cases).toHaveLength(3 + 12 + 30);
  const cardsOf = (ids: readonly string[]) => ids.map((id) => ({ ...useCard, id }));
  const fast = { interval: 1 };

  const wrong: { order: string; redrawn?: string[]; newest?: string[] }[] = [];
  for (const order of cases) {
    const { host, approvals } = approvingKey();
    let answerList: ((cards: Card[]) => void) | undefined;
    const { view, push, told } = windowOf((channel) => {
      if (channel === "inf:cards:list") return new Promise((resolve) => (answerList = resolve));
      if (channel === "inf:secrets:approvals") return approvals;
      return {};
    }, host);
    let reading: Promise<unknown> | undefined;
    let redrawn: string[] | undefined;
    for (const step of order) {
      if (step === "read") {
        reading = view.dispatch("inf:cards:list", []);
        await vi.waitFor(() => expect(answerList).toBeDefined(), fast);
      } else if (step === "answer") {
        answerList?.(cardsOf(HEARD.answer));
        await reading;
      } else if (step === "standing") {
        const from = told.length;
        push("inf:secrets:changed", {});
        // The push itself is told on, then the approver's redraw ends with its own.
        const after = () => told.slice(from);
        await vi.waitFor(
          () =>
            expect(after().filter(([channel]) => channel === "inf:secrets:changed")).toHaveLength(
              2,
            ),
          fast,
        );
        redrawn = after()
          .filter(([channel]) => channel === "inf:cards")
          .map(([, cards]) => (cards as Card[]).map((card) => card.id))
          .at(-1);
      } else push("inf:cards", cardsOf(HEARD[step]));
    }
    const newest = newestHeard(order);
    if (JSON.stringify(redrawn) !== JSON.stringify(newest))
      wrong.push({ order: order.join(" "), redrawn, newest });
    for (const done of views.splice(0)) done.dispose();
  }
  expect(wrong).toEqual([]);
});

// docs/card-authoring.md, "Files for the captain": a Save, Save all or View of a file whose kept
// copy is on the window's own computer reads that copy and asks the first mate's computer for
// nothing. A 152.6 MB film saved on the computer that made it used to cross the network twice.

const TASK = "t1";
const FILM_CARD = "card-t1";
/** What the home answers for a file no version of the card carries now (`CardFileReads`). */
const NOT_CARRIED = "This card no longer carries that file.";

/** A recording longer than one piece: the real one, over and over. */
const FILM = (() => {
  const once = movingBoxBytes();
  return Buffer.concat(Array(Math.ceil((1.2 * CARD_FILE_PIECE_BYTES) / once.length)).fill(once));
})();
const LAST_PIECE = CARD_FILE_PIECE_BYTES;

/** A computer that ran the task, with the film kept as its crewmate's card kept it. */
async function madeHere() {
  const worktree = scratchDir("film-worktree-");
  writeFileSync(join(worktree, "walkthrough.mp4"), FILM);
  const workDir = scratchDir("film-work-");
  const cards = join(workDir, "tasks", TASK, "cards");
  const root = { worktree, dir: cards, taskId: TASK, protectedPlaces: [] };
  const [kept] = await keepCardFiles(["walkthrough.mp4"], root);
  if (!kept) throw new Error("The film was not kept");
  rmSync(worktree, { recursive: true });
  const film: CardFile = { ...kept, computer: "view" };
  return { workDir, cards, film, copy: join(cards, `${film.id}.file`) };
}

function filmCard(files: CardFile[], id = FILM_CARD): Card {
  return { ...useCard, id, taskId: TASK, author: "crewmate", title: "The film is ready", files };
}

/** One piece of the film as the first mate's computer answers it, read back from the computer that made it. */
function filmPiece(film: CardFile, offset: number) {
  const { name, bytes, sha256 } = film;
  const data = FILM.subarray(offset, offset + CARD_FILE_PIECE_BYTES).toString("base64");
  return { name, bytes, sha256, offset, data };
}

type Window = ReturnType<typeof windowOf>;

/** Each place a window hears of a card whose file it offers, by the request or push that brought it. */
const HEARD_FILM: Record<string, (window: Window, film: CardFile) => unknown> = {
  "a push of the stack": ({ push }, film) => push("inf:cards", [filmCard([film])]),
  "the stack read at its start": ({ view }) => view.dispatch("inf:cards:list", []),
  "a card brought forward": ({ view }) => view.dispatch("inf:cards:show", [FILM_CARD]),
  "a past card": ({ view }) => view.dispatch("inf:cards:past", [FILM_CARD]),
  "a past card brought forward": ({ view }) => view.dispatch("inf:cards:show-past", [FILM_CARD]),
  "a task's record, for its Files tab": ({ view }) => view.dispatch("inf:tasks:detail", [TASK]),
};

it("saves, saves all and views a film made on this computer from its own copy, asking the home for no piece", async () => {
  const here = await madeHere();
  const { film } = here;
  const pins = { "viewer/view.mjs": bytesHash(Buffer.from("the viewer")) };
  for (const [heard, hear] of Object.entries(HEARD_FILM)) {
    const window = windowOf(
      (channel, args) => {
        if (channel === "inf:cards:list") return [filmCard([film])];
        if (channel === "inf:tasks:detail") return { cards: [filmCard([film])] };
        if (channel === "inf:cards:file") return filmPiece(film, args[2] as number);
        return filmCard([film]);
      },
      undefined,
      here.workDir,
    );
    await hear(window, film);
    const read = (offset: number) =>
      window.view.dispatch("inf:cards:file", [FILM_CARD, film.id, offset]);

    const folder = scratchDir("film-downloads-");
    const saved = await saveIntoDownloads({ folder, read });
    expect(saved.savedAs, heard).toBe("walkthrough.mp4");
    expectBytesEqual(readFileSync(saved.path), FILM);

    const all = await saveAllIntoDownloads({
      folder,
      name: "Record the walkthrough",
      files: [{ id: film.id, read }],
    });
    expect(all, heard).toMatchObject({ saved: 1, failed: [] });
    expectBytesEqual(readFileSync(join(all.path, "walkthrough.mp4")), FILM);

    const viewer = windowFileViews(window.view as Parameters<typeof windowFileViews>[0], pins);
    const opened = await viewer.open(FILM_CARD, film.id);
    if (!("id" in opened)) throw new Error(`The film did not open: ${opened.refused}`);
    const end = `bytes=${LAST_PIECE}-`;
    const played = await viewer.answer(opened.id, "file", end, "GET");
    expectBytesEqual(Buffer.from(await played.arrayBuffer()), FILM.subarray(LAST_PIECE));

    expect(
      window.asked.filter(([channel]) => channel === "inf:cards:file"),
      heard,
    ).toEqual([]);
  }
});

type Carries = {
  /** Whether the card carries the film as the window last heard it. */
  heard: boolean;
  /** Whether it does at the home now. */
  home: boolean;
  hear: (window: Window, film: CardFile) => unknown;
};
const CARRIES: Record<string, Carries> = {
  "the card on the stack carries it": {
    heard: true,
    home: true,
    hear: ({ push }, film) => push("inf:cards", [filmCard([film])]),
  },
  "a newer version of the card carries it no more": {
    heard: false,
    home: false,
    hear: ({ push }, film) => {
      push("inf:cards", [filmCard([film])]);
      push("inf:cards", [filmCard([])]);
    },
  },
  "only another card carries it": {
    heard: false,
    home: false,
    hear: ({ push }, film) => push("inf:cards", [filmCard([film], "card-t2"), filmCard([])]),
  },
  "the ended card carried it": {
    heard: true,
    home: true,
    hear: ({ push, view }) => {
      push("inf:cards", []);
      return view.dispatch("inf:cards:past", [FILM_CARD]);
    },
  },
  "the ended card came back without it and ended again": {
    heard: false,
    home: false,
    hear: async ({ push, view }) => {
      await view.dispatch("inf:cards:past", [FILM_CARD]);
      push("inf:cards", [filmCard([])]);
      push("inf:cards", []);
    },
  },
  "nothing was heard of the card yet": { heard: false, home: true, hear: () => {} },
};

type Here = Awaited<ReturnType<typeof madeHere>>;
const OTHER_BYTES = Buffer.from(FILM).reverse();
/** What stands where this computer keeps the film, and whether that is the film. */
const COPIES: Record<string, { whole: boolean; make: (here: Here) => void }> = {
  "the kept copy": { whole: true, make: () => {} },
  nothing: { whole: false, make: ({ copy }) => rmSync(copy) },
  "a copy cut short": {
    whole: false,
    make: ({ copy }) => writeFileSync(copy, FILM.subarray(0, LAST_PIECE + 1)),
  },
  "a copy grown longer": {
    whole: false,
    make: ({ copy }) => writeFileSync(copy, Buffer.concat([FILM, Buffer.from("more")])),
  },
  "other bytes of the film's size": {
    whole: false,
    make: ({ copy }) => writeFileSync(copy, OTHER_BYTES),
  },
  "a link to the film": {
    whole: false,
    make: ({ copy }) => {
      renameSync(copy, `${copy}.elsewhere`);
      symlinkSync(`${copy}.elsewhere`, copy);
    },
  },
  "a folder": {
    whole: false,
    make: ({ copy }) => {
      rmSync(copy);
      mkdirSync(copy);
    },
  },
  "the film only at the path the card names": {
    whole: false,
    make: ({ copy }) => renameSync(copy, `${copy}.elsewhere`),
  },
};

/** What becomes of the copy once the Save has its first piece: whether the film stands there then. */
const THEN: Record<string, { whole?: boolean; change: (here: Here) => void }> = {
  "stays as it is": { change: () => {} },
  "goes with its task's folder": {
    whole: false,
    change: ({ cards }) => rmSync(cards, { recursive: true }),
  },
  "is written over with other bytes of its size": {
    whole: false,
    change: ({ copy }) => {
      if (statSync(copy, { throwIfNoEntry: false })?.isDirectory())
        rmSync(copy, { recursive: true });
      writeFileSync(copy, OTHER_BYTES);
    },
  },
  "is kept again whole": {
    whole: true,
    change: ({ copy }) => {
      rmSync(copy, { recursive: true, force: true });
      writeFileSync(copy, FILM);
    },
  },
};

// The rule: a piece comes from this computer's copy exactly when the card, as last heard, carries
// the file and what stands at the place its id names is a plain file of the card's size and sha256;
// any other piece is asked of the home. What lands in Downloads is the card's file, or nothing and
// the home's words.
it("reads this computer's copy only while it is the file the card carries, and saves the film whole or not at all", async () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const [carries, card] of Object.entries(CARRIES))
    for (const [stands, copy] of Object.entries(COPIES))
      for (const [then, later] of Object.entries(THEN)) {
        cases += 1;
        const here = await madeHere();
        copy.make(here);
        // Made a while before the Save, as a finished film is, so a later write shows in its time.
        const anHourAgo = Date.now() / 1000 - 3600;
        if (existsSync(here.copy)) utimesSync(here.copy, anHourAgo, anHourAgo);
        const film = { ...here.film, path: `${here.copy}.elsewhere` };
        const window = windowOf(
          (channel, args) => {
            if (channel !== "inf:cards:file") return filmCard([film]);
            if (!card.home) throw new Error(NOT_CARRIED);
            return filmPiece(film, args[2] as number);
          },
          undefined,
          here.workDir,
        );
        await card.hear(window, film);
        const folder = scratchDir("film-downloads-");
        const outcome = await saveIntoDownloads({
          folder,
          read: async (offset) => {
            const piece = await window.view.dispatch("inf:cards:file", [
              FILM_CARD,
              film.id,
              offset,
            ]);
            if (offset === 0) later.change(here);
            return piece;
          },
        }).then(
          (saved) => createHash("sha256").update(readFileSync(saved.path)).digest("hex"),
          (error: Error) => error.message,
        );
        for (const view of views.splice(0)) view.dispose();
        const asked = window.asked
          .filter(([channel]) => channel === "inf:cards:file")
          .map(([, args]) => args[2]);
        const wholeThen = later.whole ?? copy.whole;
        const expected = {
          outcome: card.home ? film.sha256 : NOT_CARRIED,
          asked: !card.home
            ? [0]
            : [
                ...(card.heard && copy.whole ? [] : [0]),
                ...(card.heard && wholeThen ? [] : [LAST_PIECE]),
              ],
        };
        if (JSON.stringify({ outcome, asked }) !== JSON.stringify(expected))
          wrong.push(`${carries}; ${stands}, which ${then}: ${outcome}, asked ${asked}`);
        for (const dir of [here.workDir, folder]) rmSync(dir, { recursive: true });
      }
  expect(wrong).toEqual([]);
  expect(cases).toBe(6 * 8 * 4);
}, 60_000);

// Intent: INA-225 - "a refused or locked read is told apart from no key and from
// not set up, and the card and the Settings, Devices row say so"; the presses
// are this Mac's own, so the home never hears them.
it("fills this Mac's row with its refused key, and answers Unlock approvals and Make a new key here", async () => {
  const { host } = approvingKey();
  if (!("custody" in host)) throw new Error("A Mac keeps its key in custody.");
  const custody = disposableCustody();
  custody.slots.set("root", Buffer.from("{}"));
  custody.state = "locked";
  const { view, asked } = windowOf(
    (channel) =>
      channel === "inf:secrets:view"
        ? { availability: "available", devices: [], message: null }
        : { asked: false, waiting: [] },
    { ...host, custody, unlock: async () => "refused-asks" },
  );
  const row = (line: string, replace: boolean) => ({
    approverKeyHere: { paired: "view", line, replace },
  });
  expect(await view.dispatch("inf:secrets:view", [])).toMatchObject(
    row(m.secretsMacKeyRefused(), false),
  );
  expect(
    await view.dispatch("inf:secrets:action", [{ kind: "unlock-approver-key" }]),
  ).toMatchObject({
    ...row(m.secretsMacKeyStillRefused(), true),
    message: m.secretsMacKeyStillRefused(),
  });
  await view.dispatch("inf:secrets:action", [{ kind: "replace-approver-key" }]);
  expect(asked.filter(([channel]) => channel === "inf:secrets:action")).toEqual([]);
});
