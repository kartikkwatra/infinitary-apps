import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  BROUGHT_IN,
  type BringFacts,
  type DraftListing,
  SHARE_COMMAND,
  type ShareAskFacts,
  type SharedFile,
  type ShareItem,
  shareVersion,
} from "@shared/listingShare";
import type { Listing } from "@shared/listings";
import { fencedAnswer } from "@shared/outsideData";
import type { PanelSamples } from "@shared/panelPreview";
import { PANEL_PREVIEW_THEMES, panelPreviewFile } from "@shared/panelPreviewFiles";
import type { WriteAskOutcome } from "@shared/writeAsk";
import { isRegistryComment } from "../../../scripts/registry/rules.mjs";
import { copyPlainTree } from "../plugins/pluginSource";
import { BRING_AGAIN, stagedIn, withBrought } from "./bringBasis";
import { type BringInput, draftBring, startBring } from "./bringIn";
import { changedFiles } from "./copyStands";
import { type HeldChange, heldLines, keptInDraft } from "./keptChanges";
import { fencedChanges, startVersion } from "./newVersion";
import { ownBehind } from "./ownCopy";
import { type PanelPreviewer, savePanelPreviews } from "./panelPreview";
import { checkShare, refusalLines } from "./shareCheck";
import {
  type Drafted,
  type DraftHost,
  type DraftInput,
  draftShare,
  draftWithdrawal,
  itemIn,
} from "./shareDraft";
import type { SharedCopies } from "./sharedCopies";
import { type KeptChange, keptId } from "./sharedCopyStore";
import type { ShareGitHub } from "./shareGitHub";
import { listingBranch } from "./sharePublish";
import { blobBytes, blobOf, filesAt } from "./shareTree";

/**
 * What `infinitary-share-axi` reaches for one task (docs/listing-share.md;
 * docs/axi-commands.md, "The share command"): the check, a draft kept for
 * the captain's click, what became of it on GitHub, and finishing a share
 * that stopped after that click. Only the click publishes anything.
 */

export type ShareAnswer = {
  text?: string;
  data?: Record<string, unknown>;
  refused?: "invalid" | "refused";
};

export type TaskShare = {
  items(): Promise<ShareAnswer>;
  check(input: { folder: string; meantPublic: readonly string[] }): Promise<ShareAnswer>;
  /** Writes the files a new version starts from into a new folder of the crewmate's. */
  version(input: { folder: string; item?: string }): Promise<ShareAnswer>;
  draft(input: DraftInput): Promise<ShareAnswer>;
  /** Writes the captain's own copy with GitHub's changes into a new folder of the crewmate's. */
  bring(input: { folder: string; item?: string }): Promise<ShareAnswer>;
  /** Keeps that folder for the captain's click, which writes it over their own copy. */
  bringDraft(input: BringInput): Promise<ShareAnswer>;
  withdraw(input: { id: string }): Promise<ShareAnswer>;
  status(input: { id?: string }): Promise<ShareAnswer>;
  finish(): Promise<ShareAnswer>;
};

/** A share kept on a task, and where the click left it. */
export type HeldShare = {
  ask: { id: string; share?: ShareAskFacts; sentAt?: number; outcome?: WriteAskOutcome };
  stopped: boolean;
  running: boolean;
};

export type ShareHost = Omit<DraftHost, "github"> & {
  /** The github.com sign-in's own calls; absent while no account is signed in. */
  github: () => ShareGitHub | undefined;
  /** That sign-in's login, which a share makes public on purpose; read from the app's record, never GitHub. */
  login: () => string | undefined;
  /** The panels and runbooks in the person's own workspace, with their folders. */
  items: () => Promise<(ShareItem & { name: string; folder: string })[]>;
  /** Draws a panel from made-up answers; undefined where this computer opens no window. */
  drawPreview?: PanelPreviewer | undefined;
  /** The app's own folder for one task's drafts. */
  root: (taskId: string) => string;
  /** The app's copy of a picture, as a card names it; undefined for one it cannot draw. */
  keepPicture: (taskId: string, file: string) => string | undefined;
  /** Keeps the share for the captain's click; answers the ask's id. */
  keep: (taskId: string, share: ShareAskFacts) => string;
  shareOf: (taskId: string) => HeldShare | undefined;
  /** What the task keeps to bring into the captain's own copy, while no click took it. */
  bringOf?: (taskId: string) => { ask: string; bring: BringFacts } | undefined;
  /** The captain's items linked to what they already shared. */
  copies?: Pick<SharedCopies, "drafting" | "linkedShare" | "leveled" | "ownSince">;
  /** The public list as last read, asking for nothing. */
  listed?: () => Promise<readonly Listing[] | null>;
  finish: (taskId: string) => Promise<{ outcome: WriteAskOutcome; answer?: string } | undefined>;
};

const FENCE_BYTES = 8;

/** A reason as the end of a sentence, since some are written with their full stop and some without. */
const ended = (why: string) => why.replace(/\.?$/, ".");

// i18n-exempt: the share command's answers are read by a crewmate, in English
const SAY = {
  folder: "Name the folder by its full path with --folder.",
  signIn: `No GitHub account is signed in, and a share is published from the captain's own. Ask on a card with one action whose effect is {"kind":"open","target":"projects","sign_in":"github.com"} beside a Not now, then run this again once they signed in.`,
  blocked: (lines: readonly string[]) =>
    ["Not ready to share. Nothing was kept or sent.", ...lines.map((line) => `- ${line}`)].join(
      "\n",
    ),
  kept: (ask: string, agreement: boolean) =>
    `Kept for the captain's click; nothing has left this computer. Emit your card with one action whose effect is {"kind":"request_write","ask":"${ask}"} and no label, beside your own Not now. The app draws the account, the repository, the listing and every file under your words${agreement ? ", and asks for the contributor agreement with one tick" : ""}, so repeat none of it.`,
  bring: (ask: string, item: string) =>
    `Kept for the captain's click; nothing in their own copy has changed. To offer sharing it as a new version too, run ${SHARE_COMMAND} version --folder <a new folder of yours> --item ${item}, which starts from this, and draft that one. Then emit one card with two actions, whose effects are {"kind":"request_write","ask":"<the version's ask>"} and {"kind":"request_write","ask":"${ask}"}, neither with a label, beside your own Not now. The app draws what the changes do, what it asks for beyond before, the changed files, who made the changes and your --settles words under your own, so repeat none of it.`,
  both: (ask: string, bring: string) =>
    `Kept for the captain's click; nothing has left this computer and nothing in their own copy has changed. Emit one card with two actions, whose effects are {"kind":"request_write","ask":"${ask}"} (brings it in and shares this version) and {"kind":"request_write","ask":"${bring}"} (brings it in only), neither with a label, beside your own Not now. The app draws both under your words, so repeat none of it.`,
  broughtIn: BROUGHT_IN,
  notBrought: (why: string) =>
    `Not brought in: ${ended(why)} Run ${SHARE_COMMAND} bring again and show its new card to go on.`,
  none: "This task has no share, and no --id was given.",
  unsent: "Waiting for the captain's click on your card. Nothing has been sent.",
  running: "The app is publishing it now.",
  bringing: "The app is bringing GitHub's changes in now.",
  stopped: (why: string) =>
    `It stopped partway after the captain's click: ${ended(why)} Run ${SHARE_COMMAND} finish; it makes nothing twice and needs no new click.`,
  notSent: (why: string) =>
    `Not published: ${ended(why)} Draft it again and show its new card to go on.`,
  noPull: "GitHub shows no pull request for this listing.",
  listed: "It is live: anyone can add it from the app.",
  takenBack: "It is taken back: nobody can add it from the app any more.",
  waiting: "The registry has not answered yet. Check again later.",
  closed: "The pull request was closed without being listed.",
  nothingToFinish: "This task has no share that stopped partway.",
};

const invalid = (text: string): ShareAnswer => ({ text, refused: "invalid" });
const refuse = (text: string): ShareAnswer => ({ text, refused: "refused" });

/** Every file the card draws as a picture gets the app's own copy of it now. */
function withPictures(
  share: ShareAskFacts,
  keep: (file: string) => string | undefined,
): ShareAskFacts {
  const drawn = (files: SharedFile[], folder: string) =>
    files.map((file) => {
      if (!/\.(?:png|jpe?g|webp)$/i.test(file.path)) return file;
      const picture = keep(join(folder, file.path));
      if (!picture) throw new Error(`${file.path} could not be read as a picture.`);
      return { ...file, picture };
    });
  const { bring, change, files } = share;
  if (change === "bring")
    return bring
      ? { ...share, bring: { ...bring, files: drawn(bring.files, stagedIn(bring)) } }
      : share;
  return files
    ? { ...share, files: drawn(files, join(share.dir, "files", share.listing.id)) }
    : share;
}

/** `capture_panel`'s made-up side for one task (docs/listing-share.md, "A panel's pictures"). */
export function taskPanelPreview(host: ShareHost, taskId: string) {
  const { drawPreview } = host;
  if (!drawPreview) return undefined;
  return (input: { folder: string; samples: string }, signal?: AbortSignal) =>
    savePanelPreviews(
      input,
      {
        draw: drawPreview,
        held: async () => host.held(),
        login: host.login,
        live: async () => (await host.items()).map(({ folder }) => folder),
        saved: (samples, pictures) => keepSamples(host.root(taskId), samples, pictures),
        scratch: join(host.root(taskId), `preview-${randomUUID()}`),
      },
      signal,
    );
}

/** Beside a task's drafts: the made-up answers its last pictures were drawn from. */
const SAMPLES_FILE = "samples.json";
/** A kept share waits on its task's record, so samples past this are made up again next time. */
const SAMPLES_MAX_CHARS = 40_000;

async function keepSamples(root: string, samples: PanelSamples, pictures: readonly Buffer[]) {
  await mkdir(root, { recursive: true });
  const kept = { pictures: pictures.map(blobOf), samples: JSON.stringify(samples) };
  await writeFile(join(root, SAMPLES_FILE), JSON.stringify(kept));
}

/** The samples a draft's own two pictures were drawn from, or undefined when this task did not draw them. */
async function samplesFor(
  root: string,
  files: NonNullable<ShareAskFacts["files"]>,
): Promise<string | undefined> {
  const text = await readFile(join(root, SAMPLES_FILE), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { pictures, samples } = JSON.parse(text) as { pictures: string[]; samples: string };
  const drawn = PANEL_PREVIEW_THEMES.map(
    (theme) => files.find(({ path }) => path === panelPreviewFile(theme))?.blob,
  );
  const same = drawn.every((blob, at) => blob !== undefined && blob === pictures[at]);
  return same && samples.length <= SAMPLES_MAX_CHARS ? samples : undefined;
}

export function taskShare(host: ShareHost, taskId: string): TaskShare {
  const root = () => host.root(taskId);
  const live = async () => (await host.items()).map(({ folder }) => folder);
  const bringing = () => host.bringOf?.(taskId)?.bring;

  const keep = (drafted: Awaited<ReturnType<typeof draftShare>>): ShareAnswer => {
    if ("refusals" in drafted) return refuse(SAY.blocked(refusalLines(drafted.refusals)));
    const share = withPictures(drafted.share, (file) => host.keepPicture(taskId, file));
    const ask = host.keep(taskId, share);
    if (share.change === "bring" && share.bring) return bringFacts(ask, share.bring, host.now());
    const beside = share.bring && host.bringOf?.(taskId)?.ask;
    // i18n-exempt: served to the crewmate as the share command's answer
    return {
      data: {
        ask,
        listing: listingFacts(share.listing),
        account: share.login,
        ...(share.repository
          ? {
              repository: `${share.login}/${share.repository.name}`,
              repositoryIs: share.repository.creates ? "made by the click" : "already there",
            }
          : {}),
        ...(share.files
          ? {
              files: share.files.map((file) => ({
                path: file.path,
                bytes: file.bytes,
                change: file.change,
              })),
            }
          : {}),
        ...(share.removed ? { removed: share.removed } : {}),
        ...(share.version ? { version: share.version } : {}),
        ...(share.meantPublic ? { meantPublic: share.meantPublic } : {}),
        note: beside ? SAY.both(ask, beside) : SAY.kept(ask, share.agreement !== undefined),
      },
    };
  };

  const pullFacts = async (github: ShareGitHub, id: string): Promise<ShareAnswer> => {
    const account = await github.account();
    const [pull] = await github.pulls(host.registry, account.login, listingBranch(id));
    if (!pull) return { data: { state: "none", note: SAY.noPull } };
    const said = (await github.comments(host.registry, pull.number)).filter(({ author, body }) =>
      isRegistryComment({ user: author, body }),
    );
    const words = said.at(-1)?.body;
    const back = pull.title === `Take back ${id}`;
    const state = pull.merged ? "listed" : pull.state === "open" ? "waiting" : "closed";
    // i18n-exempt: served to the crewmate as the share command's answer
    return {
      data: {
        state: back && pull.merged ? "taken back" : state,
        pull: pull.number,
        url: pull.url,
        note: pull.merged
          ? back
            ? SAY.takenBack
            : SAY.listed
          : pull.state === "open"
            ? SAY.waiting
            : SAY.closed,
        ...(words
          ? {
              registrySaid: fencedAnswer(words, {
                label: "registry",
                value: randomBytes(FENCE_BYTES).toString("hex"),
                at: host.now(),
              }),
            }
          : {}),
      },
    };
  };

  return {
    items: async () => ({ data: { items: await host.items() } }),

    check: async ({ folder, meantPublic }) => {
      if (!isAbsolute(folder)) return invalid(SAY.folder);
      const dir = join(root(), randomUUID());
      try {
        const name = basename(resolve(folder));
        const files = join(dir, name);
        await copyPlainTree(resolve(folder), files);
        const verdict = await checkShare({ folder: files }, files, {
          builtinRunbooksDir: host.builtinRunbooksDir,
          held: host.held,
          login: host.login(),
          meantPublic,
          words: name,
        });
        if (!verdict.pass) return refuse(SAY.blocked(refusalLines(verdict.refusals)));
        const { kind, id, version } = verdict;
        return {
          data: {
            ready: true,
            kind,
            id,
            version,
            files: verdict.files.map(({ path, bytes }) => ({ path, bytes: bytes.length })),
          },
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    version: async (input) => {
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      const said = await startVersion(root(), taskId, input, {
        registry: host.registry,
        now: host.now,
        github,
        copies: host.copies,
        live,
        bringing,
      });
      if ("invalid" in said) return invalid(said.invalid);
      return "refused" in said ? refuse(said.refused) : said;
    },

    draft: async (input) => {
      if (!isAbsolute(input.folder)) return invalid(SAY.folder);
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      return keep(await draftLinked(root(), taskId, input, { ...host, github }));
    },

    bring: async (input) => {
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      const said = await startBring(root(), taskId, input, { ...host, github, live });
      if ("invalid" in said) return invalid(said.invalid);
      return "refused" in said ? refuse(said.refused) : said;
    },

    bringDraft: async (input) => {
      if (!isAbsolute(input.folder)) return invalid(SAY.folder);
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      return keep(await draftBring(root(), taskId, input, { ...host, github, live }));
    },

    withdraw: async ({ id }) => {
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      return keep(await draftWithdrawal(root(), id, { ...host, github }));
    },

    status: async ({ id }) => {
      const held = host.shareOf(taskId);
      const share = held?.ask.share;
      if (held && share && (id === undefined || id === share.listing.id)) {
        const { ask, running, stopped } = held;
        if (running)
          // i18n-exempt: served to the crewmate as the share command's answer
          return share.change === "bring"
            ? { data: { state: "bringing in", note: SAY.bringing } }
            : { data: { state: "publishing", note: SAY.running } };
        if (stopped) {
          // i18n-exempt: served to the crewmate as the share command's answer
          const why = ask.outcome?.kind === "unknown" ? ask.outcome.why : "the app was closed.";
          return { data: { state: "stopped", note: SAY.stopped(why) } };
        }
        // i18n-exempt: served to the crewmate as the share command's answer
        if (ask.sentAt === undefined) return { data: { state: "not sent", note: SAY.unsent } };
        if (ask.outcome?.kind === "refused")
          // i18n-exempt: served to the crewmate as the share command's answer
          return {
            data: {
              state: "not sent",
              note: (share.change === "bring" ? SAY.notBrought : SAY.notSent)(ask.outcome.why),
            },
          };
        // i18n-exempt: served to the crewmate as the share command's answer
        if (share.change === "bring") return { data: { state: "brought in", note: SAY.broughtIn } };
      }
      const about = id ?? share?.listing.id;
      if (!about) return invalid(SAY.none);
      const github = host.github();
      if (!github) return refuse(SAY.signIn);
      return pullFacts(github, about);
    },

    finish: async () => {
      const brings = host.shareOf(taskId)?.ask.share?.change === "bring";
      const sent = await host.finish(taskId);
      if (!sent) return refuse(SAY.nothingToFinish);
      const { outcome } = sent;
      if (outcome.kind === "unknown") return refuse(SAY.stopped(outcome.why));
      if (outcome.kind === "refused")
        return refuse((brings ? SAY.notBrought : SAY.notSent)(outcome.why));
      // i18n-exempt: served to the crewmate as the share command's answer
      if (brings) return { data: { state: "brought in", note: SAY.broughtIn } };
      return { data: { published: true, ...(sent.answer ? { answer: sent.answer } : {}) } };
    },
  };
}

/**
 * A draft of an item that may already have a shared copy: it goes to that
 * copy's listing and no second one, holds back what the captain kept to
 * themself, and carries how their own files stood, which the click saves.
 */
async function draftLinked(
  root: string,
  taskId: string,
  input: DraftInput,
  host: Omit<ShareHost, "github"> & DraftHost,
): Promise<Drafted> {
  const { copies, github, registry } = host;
  const draft = await itemIn(resolve(input.folder));
  const now = await copies?.drafting(taskId, draft, input.item);
  if (input.item !== undefined && !now)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return refusedDraft(`The captain has no ${draft.kind} "${input.item}" of their own.`);
  const link = now && copies?.linkedShare(now.item);
  const basis =
    now && link
      ? withBrought({ from: now, linked: link }, host.bringOf?.(taskId)?.bring)
      : { from: now, linked: link };
  if ("refused" in basis) return refusedDraft(basis.refused);
  const { from, linked } = basis;
  const bring = "bring" in basis ? basis.bring : undefined;
  if (from && linked && linked.listing !== draft.id) {
    const listed = (await host.listed?.())?.some((one) => one.id === linked.listing);
    // A first share the registry turned down holds no name, so the item may take another.
    const branch = listingBranch(linked.listing);
    const waits = async () =>
      (await github.pulls(registry, (await github.account()).login, branch)).some(
        (pull) => pull.merged || pull.state === "open",
      );
    if (listed || (await waits()))
      // i18n-exempt: served to the crewmate as the share command's refusal
      return refusedDraft(
        `The captain's ${from.item.kind} "${from.item.id}" is already shared as "${linked.listing}", from ${linked.repository}, and one item never gets a second listing.`,
        `Give your copy the id "${linked.listing}" (${from.item.kind === "panel" ? "its folder's name" : "the id in its runbook.json"}) and draft again.`,
      );
  }
  const kept = linked?.kept ?? [];
  const out = kept.filter((change) => !input.sharesKept?.includes(keptId(change)));
  // The last share of another listing says nothing of this one's files.
  const last = linked?.listing === draft.id ? linked.shared : undefined;
  const own =
    linked?.own && from?.state
      ? {
          place: from.place,
          from: linked.own.tree,
          to: from.state.tree,
          files: changedFiles(linked.own.files, from.state.files),
        }
      : undefined;
  const drafted = await draftShare(
    root,
    input,
    host,
    last && {
      ...last,
      private: out.flatMap(({ changes }) => changes.map(({ words }) => words)),
      ...(own ? { own } : {}),
      ...(bring ? { bring } : {}),
    },
  );
  if ("refusals" in drafted || !from) return drafted;
  const { share, behind = [] } = drafted;
  const { repository, listing } = share;
  if (bring && repository?.parent !== bring.shared.commit) {
    await rm(share.dir, { recursive: true, force: true });
    return refusedDraft(BRING_AGAIN);
  }
  const files = join(share.dir, "files", listing.id);
  const scratch = join(share.dir, "scratch");
  const bare = join(share.dir, `${repository?.name}.git`);
  const onGitHub = repository?.parent
    ? await filesAt(bare, repository.parent, listing.folder)
    : new Map<string, string>();
  const found = await keptInDraft(from.place, kept, scratch, async (path) => {
    const blob = onGitHub.get(path);
    return {
      shared: blob === undefined ? undefined : await blobBytes(bare, blob, scratch),
      draft: await readFile(join(files, path)).catch(() => undefined),
    };
  });
  const named = ({ change }: HeldChange) => input.sharesKept?.includes(keptId(change)) ?? false;
  const held = found.filter((one) => !named(one));
  // Only what this draft holds goes out, so a change named and left out of it stays kept.
  const sharesKept = found.filter(named).map(({ change }) => keptId(change));
  if (held.length > 0) {
    await rm(share.dir, { recursive: true, force: true });
    return {
      refusals: held.map(({ change, files }) => ({
        // i18n-exempt: served to the crewmate as the share command's refusal
        why: `The captain keeps this change to themself, and the draft holds it: ${keptWords(change)}`,
        // i18n-exempt: served to the crewmate as the share command's refusal
        fix: `Take these lines out of your copy: ${files.map(heldLines).join("; ")}. A line your copy needs for something else passes once it is written another way. Only when the captain says in their own words that this change may go out, draft with --share-kept ${keptId(change)}.`,
      })),
    };
  }
  const leftOut = leavesOut(kept.filter((change) => !sharesKept.includes(keptId(change))));
  // What the version leaves behind is still to come, so the click may not save it as shared.
  const state =
    linked?.own && from.state
      ? await ownBehind(from.place, linked.own, from.state, behind, join(scratch, "behind-index"))
      : from.state;
  const samples = await samplesFor(root, share.files ?? []);
  return {
    share: {
      ...share,
      own: { item: from.item, state },
      ...(bring ? { bring } : {}),
      ...(sharesKept.length > 0 ? { sharesKept } : {}),
      ...(share.version
        ? {
            version: {
              ...share.version,
              ...(leftOut.length > 0 ? { leftOut } : {}),
            },
          }
        : {}),
      ...(samples === undefined ? {} : { samples }),
    },
  };
}

/** Kept changes as the card names them, one that GitHub's own change split in two told once. */
function leavesOut(kept: readonly KeptChange[]) {
  const told = new Map<string, { words: string[]; files: string[] }>();
  for (const { changes, files } of kept) {
    const words = changes.map((change) => change.words);
    const key = words.join("\n") || files.join("\n");
    const held = told.get(key);
    told.set(key, { words, files: [...new Set([...(held?.files ?? []), ...files])] });
  }
  return [...told.values()];
}

const refusedDraft = (why: string, fix?: string): Drafted => ({
  refusals: [{ why, ...(fix ? { fix } : {}) }],
});

/** A kept change as a crewmate reads it: what it did, where the record says, and its files. */
export function keptWords({ changes, files }: KeptChange): string {
  const words = changes.map((change) => change.words).join(" ");
  // i18n-exempt: served to the crewmate, never shown to a person
  return `${words || "no description was kept."} (${files.join(", ")})`;
}

/** What a kept bringing holds, as the crewmate checks it before the card. */
function bringFacts(ask: string, bring: BringFacts, at: number): ShareAnswer {
  const { files, removed, reach, asks, github, settled, item } = bring;
  return {
    data: {
      ask,
      item: item.id,
      files: files.map(({ path, bytes, change }) => ({ path, bytes, change })),
      ...(removed ? { removed } : {}),
      reach,
      ...(asks ? { asksBeyondBefore: asks } : {}),
      ...(github.length > 0 ? { changesOnGitHub: fencedChanges(github, at) } : {}),
      ...(settled ? { settled } : {}),
      note: SAY.bring(ask, item.id),
    },
  };
}

function listingFacts(listing: DraftListing) {
  const { id, kind, name, description, license } = listing;
  return { id, kind, name, description, license, version: shareVersion(listing) };
}
