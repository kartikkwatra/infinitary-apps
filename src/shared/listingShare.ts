import { z } from "zod";
import { type Listing, listedAddsSchema, listingSchema } from "./listings";
import type { ConsentSummary } from "./plugins/manifest";
import type { CopyChange } from "./sharedCopies";
import { type ShareItem, shareItemSchema } from "./shareItem";

export { type ShareItem, shareItemSchema };

/**
 * Sharing a panel or runbook of the person's own from the app
 * (docs/listing-share.md): the names the command, the card and the click
 * agree on, and what a kept share holds until that click.
 */

/** The command a crewmate drafts, follows and finishes a share with. */
export const SHARE_COMMAND = "infinitary-share-axi";

/** What a click that only brings GitHub's changes in did, as its crewmate hears it. */
// i18n-exempt: served to the crewmate as a command's answer and a wake
export const BROUGHT_IN =
  "The captain's own copy holds GitHub's changes now. Nothing was published.";

/** The built-in runbook whose skill guides that crewmate. */
export const SHARE_RUNBOOK_ID = "share";

/** The one tick the card asks for before a first share, and its value. */
export const SHARE_AGREEMENT_FIELD = "inf-share-agreement";
export const SHARE_AGREEMENT_VALUE = "accept";

/** What an author replies to accept the agreement; its check reads these exact words (scripts/contributor-agreement.mjs). */
// i18n-exempt: the exact sentence the agreement's check reads
export const SHARE_AGREEMENT_SENTENCE =
  "I agree that my submission is governed by the Contributor License Agreement";

/** What an item's share task was asked for, as an app from before `bring` reads it too. */
const OPEN_ASKS = ["share", "take-back"] as const;

/**
 * What a press asks of the item's one share task: to share it, or a new
 * version of it, to take its listing back, or to bring what changed on GitHub
 * into the person's own.
 */
export const SHARE_ASKS = [...OPEN_ASKS, "bring"] as const;
export type ShareAskKind = (typeof SHARE_ASKS)[number];

/** A press on an item of the person's own; one with no `ask` shares it. */
export const shareRequestSchema = shareItemSchema.extend({
  ask: z.enum(SHARE_ASKS).optional(),
  /** The card it was pressed on (`Card.newVersions`); absent for a press in Settings. */
  card: z.string().max(128).optional(),
});
export type ShareRequest = z.infer<typeof shareRequestSchema>;

/**
 * How an item the person made stands in the public list: `unshared`, not
 * listed as theirs; `shared`; `taken-back` by them; withdrawn as `harmful`, or
 * because its files are `gone`; `signed-out`, listed under its id while no
 * github.com sign-in says whose it is; `unread`, no list was ever read.
 */
export const MINE_STANDS = [
  "unshared",
  "shared",
  "taken-back",
  "harmful",
  "gone",
  "signed-out",
  "unread",
] as const;
export type MineStands = (typeof MINE_STANDS)[number];

export const mineItemSchema = shareItemSchema.extend({
  name: z.string(),
  stands: z.enum(MINE_STANDS),
  /** The newest version listed as theirs. */
  version: z.string().optional(),
  /** How many times a shared one was added; absent when the totals were never read. */
  adds: listedAddsSchema.optional(),
  /** Its listing's id, which may differ from the item's own. */
  listing: z.string().optional(),
  /** What the item's open share task was asked for; one that brings changes in reads `share`, with `bringing`. */
  open: z.enum(OPEN_ASKS).optional(),
  bringing: z.literal(true).optional(),
});
export type MineItem = z.infer<typeof mineItemSchema>;

/** The answer to Share in Settings: the task that prepares it, or why none started. */
export const shareStartSchema = z.discriminatedUnion("started", [
  z.object({
    started: z.literal(true),
    taskId: z.string(),
    title: z.string(),
    already: z.boolean(),
  }),
  z.object({
    started: z.literal(false),
    why: z.enum(["runbook-off", "not-yours", "could-not-start"]),
  }),
]);
export type ShareStart = z.infer<typeof shareStartSchema>;

/** A listing as the card shows it: a repository the click makes has no number yet. */
export type DraftListing = Omit<Listing, "repositoryId"> & { repositoryId?: number };

/** One file that becomes public, named by git's own hash of its bytes, so what is shown is what is pushed. */
export type SharedFile = {
  path: string;
  blob: string;
  bytes: number;
  change: "new" | "changed" | "same";
  /** The app's own copy of a picture, by the address a card names it with. */
  picture?: string;
};

/**
 * `undone`: a version drops or takes back part of what GitHub gained; `clash`: both sides changed the same place;
 * `behind`: only the person's own changed, and the version drops part of it.
 */
export type SettledHow = "undone" | "clash" | "behind";

/**
 * What a share of an item already on GitHub says of the copy it builds on
 * (docs/listing-share.md, "A new version"): sentences and file names, never a
 * file's lines before and after.
 */
export type VersionFacts = {
  /** The newest listed version; absent when an earlier share was never listed. */
  was?: string;
  /** For the people who added it, as the version's CHANGES.md holds it. */
  note?: string;
  /** What changed in the person's own, in sentences from the task records and commit messages. */
  changed?: string[];
  /** What GitHub gained since the last share and this version keeps. */
  github?: { files: string[]; changes: CopyChange[] };
  /** Each file where this version drops or alters what one side changed, with what each side did and what it does now. */
  settled?: { path: string; how: SettledHow; words: string }[];
  /** The changes kept to themself: what each did, and its files. */
  leftOut?: { words: string[]; files: string[] }[];
  /** The public name, line or license is another one now. */
  reworded?: true;
};

/** One item's files as the personal workspace held them: a tree in its git, and each file's hash. */
export type CopyState = {
  commit: string;
  tree: string;
  files: Record<string, string>;
  /** Files a version left behind, each at an earlier state than `commit`: the commit it is still level with. */
  behind?: Record<string, string> | undefined;
  /** The commits since those that only brought GitHub's changes in, which are no change of the person's own. */
  brought?: string[] | undefined;
};

/** Beside a clash, a place where the brought copy differs from both sides put together. */
export type BroughtHow = "clash" | "altered";

/** What a panel, or a runbook's panels, may read, use or change. */
export type ItemReach = Pick<
  ConsentSummary,
  "reads" | "views" | "integrations" | "moves" | "actions"
>;

/**
 * What changed on GitHub since the last share, worked into the person's own
 * copy and kept for their yes (docs/listing-share.md, "Bringing changes in").
 * The click writes `to` over `from` and saves `saved` and `shared` as level.
 */
export type BringFacts = {
  item: ShareItem;
  /** When GitHub's copy was read for it. */
  at: number;
  /** A folder of the app's holding the brought files as the card shows them, under the item's id. */
  dir: string;
  /** What the link held when this was worked out; a link that moved since needs a new one. */
  level: { own: string; shared: string };
  /** The person's own copy it was worked out from, and as it becomes. */
  from: CopyState;
  to: Pick<CopyState, "tree" | "files">;
  /** Their saved copy with the same change added, so what they never shared still reads as theirs alone. */
  saved: Omit<CopyState, "commit" | "brought">;
  /** The shared copy it was read from. */
  shared: { commit: string; files: Record<string, string> };
  /** What else stays with them, where a change they keep to themself met one from GitHub. */
  kept?: { at: number; from: string; to: string; files: string[]; changes: CopyChange[] }[];
  /** Each file the click adds or changes, and the ones it takes away. */
  files: SharedFile[];
  removed?: string[];
  /** What the changes do, a plain sentence each. */
  says: string[];
  /** Whether the item reads or changes more than before, in a sentence, and what its files now ask for beyond that. */
  reach: string;
  asks?: ItemReach;
  /** The commits on GitHub, by whom. */
  github: CopyChange[];
  settled?: { path: string; how: BroughtHow; words: string }[];
};

/**
 * A share kept on its task until the captain's click (`ForgeWriteAsk.share`).
 * The files wait in `dir`, a folder of the app's, as one git commit whose id
 * the listing names; nothing here has left the computer.
 */
export type ShareAskFacts = {
  /**
   * The person's own item it was made from, and how their copy stood then
   * (`sharedCopyStore.ts`), null in a workspace that has no commit yet.
   */
  own?: { item: ShareItem; state: CopyState | null };
  /** The changes kept to themself that the person said may go out after all and these files hold, each by its `keptId`. */
  sharesKept?: string[];
  /** `list` publishes a new item or version; `withdraw` only takes a listing back; `bring` publishes nothing. */
  change: "list" | "withdraw" | "bring";
  /** What the click first brings into the person's own: all a `bring` does, and what a version shared with it builds on. */
  bring?: BringFacts;
  /** The GitHub account it is published under, as its login. */
  login: string;
  dir: string;
  /** The project whose registry branch lists it, `owner/name`. */
  registry: string;
  listing: DraftListing;
  /** Git's hash of the listing file on the registry branch when this was drafted; null for a new listing. */
  before: string | null;
  /** Absent when a listing is only taken back. */
  repository?: {
    name: string;
    /** The click makes it; false when the author already has it. */
    creates: boolean;
    branch: string;
    /** The branch's commit when this was drafted, which the new commit builds on. */
    parent?: string;
  };
  files?: SharedFile[];
  /** Files of the last version this one leaves out. */
  removed?: string[];
  /** Present when it builds on files GitHub already has. */
  version?: VersionFacts;
  /** The made-up answers its pictures were drawn from, as JSON, for the next version's. */
  samples?: string;
  /** Words the app holds about the person which the crewmate named as meant to be public. */
  meantPublic?: string[];
  /** The agreement the captain's tick accepts; absent once this account accepted that version. */
  agreement?: { version: number; text: string };
};

export const parseListing = (text: string): Listing | undefined => {
  try {
    const read = listingSchema.safeParse(JSON.parse(text));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
};

/** A share as the task's timeline and the crewmate's wake name it, in place of a call. */
export function shareCall(share: Pick<ShareAskFacts, "change" | "listing">): string {
  // i18n-exempt: a code word beside the item's own id, as a call is
  if (share.change === "bring") return `bring-in ${share.listing.id}`;
  // i18n-exempt: a code word beside the item's own id, as a call is
  return `${share.change === "withdraw" ? "take-back" : "share"} ${share.listing.id} ${shareVersion(share.listing)}`;
}

/** The version a share is about: the newest the listing names. */
export function shareVersion(listing: Pick<DraftListing, "versions">): string {
  return listing.versions.at(-1)?.version ?? "";
}
