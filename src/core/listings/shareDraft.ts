import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  type BringFacts,
  type DraftListing,
  parseListing,
  type ShareAskFacts,
  type ShareItem,
} from "@shared/listingShare";
import { type Listing, listingSchema } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import { personalManifestSchema } from "@shared/personal/manifest";
import { runbookManifestSchema } from "@shared/runbooks";
import { changeRefusals, listingPath, REGISTRY_BRANCH } from "../../../scripts/registry/rules.mjs";
import { appTool } from "../axi/appToolWords";
import type { HeldIdentifier } from "../feedback/guard";
import { type ListingRefusal, treeFiles } from "../plugins/listingCheck";
import { copyPlainTree } from "../plugins/pluginSource";
import type { LastShared } from "./githubChanges";
import type { ItemPlace } from "./ownCopy";
import { checkShare } from "./shareCheck";
import type { Account, Repository, ShareGitHub } from "./shareGitHub";
import {
  commitTree,
  fetchBranch,
  filesAt,
  makeRepository,
  remoteBranches,
  repositoryAddress,
  sharedFiles,
  textAt,
} from "./shareTree";
import { onGitHubs, versionIn, writeNote } from "./versionDraft";

/**
 * A share made ready for the captain's click (docs/listing-share.md, "The
 * draft"): the files copied and committed in the app's own folder, judged as
 * the registry will judge them, with the listing written out. It reads
 * GitHub and sends it nothing.
 */

export type DraftInput = {
  /** The folder holding the panel or runbook as it should be public. */
  folder: string;
  /** The public words; an item already listed keeps each one left out. */
  name?: string;
  description?: string;
  license?: string;
  /** The repository's name; absent, the listing's own repository, else the item's id. */
  repository?: string;
  meantPublic: readonly string[];
  /** The captain's own item it is a copy of, where neither its id nor the task says. */
  item?: string;
  /** The changes kept to themself that the captain said may go out, each by its `keptId`. */
  sharesKept?: string[];
  /** What a new version brings, for the people who added it: one or two sentences. */
  note?: string;
  /** What changed in the captain's own since the last version, a sentence each, for the card. */
  changed?: string[];
  /** Each file where the version drops or alters what one side changed, with what each side did and what it does. */
  settles?: { path: string; words: string }[];
};

/** The copy on GitHub a draft builds on, when both were last level. */
export type LastShare = LastShared & {
  /** The changes kept to themself that stay out, whose words no public note may hold. */
  private: readonly string[];
  /** The captain's own item since then: its files that changed, in the trees that hold them before and after. */
  own?: { place: ItemPlace; from: string; to: string; files: readonly string[] };
  /** What the same click brings into their own first, which the version starts from. */
  bring?: BringFacts;
};

export type DraftHost = {
  github: ShareGitHub;
  registry: string;
  builtinRunbooksDir: string;
  held: () => Promise<HeldIdentifier[]>;
  /** Whether these words are the key of a task of the app's. */
  isTaskKey: (words: string) => boolean;
  now: () => number;
};

export type Drafted =
  | {
      share: ShareAskFacts;
      /** Files whose change in the captain's own the share drops. */
      behind?: readonly string[];
    }
  | { refusals: ListingRefusal[] };

const refused = (why: string, fix?: string): Drafted => ({
  refusals: [{ why, ...(fix ? { fix } : {}) }],
});

const REPOSITORY_NAME = /^(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9._-]{1,100}$/;

/** A listing's number while its repository does not exist, so its other fields can be judged. */
const UNMADE = 1;

type Registry = { dir: string; before: Listing | null; blob: string | null; unread: boolean };

/** The registry branch in a share's own folder, and the listing `id` has there. */
export async function readRegistry(dir: string, registry: string, id: string): Promise<Registry> {
  const own = join(dir, "registry.git");
  await makeRepository(own);
  const tip = await fetchBranch(own, registry, REGISTRY_BRANCH);
  const path = listingPath(id);
  const text = await textAt(own, tip, path);
  const before = text === undefined ? undefined : parseListing(text);
  return {
    dir: own,
    before: before ?? null,
    blob: (await filesAt(own, tip)).get(path) ?? null,
    unread: text !== undefined && before === undefined,
  };
}

export async function draftShare(
  root: string,
  input: DraftInput,
  host: DraftHost,
  last?: LastShare,
): Promise<Drafted> {
  // i18n-exempt: served to the crewmate as the share command's refusal
  if (!isAbsolute(input.folder)) return refused("Name the folder by its full path.");
  const dir = join(root, randomUUID());
  let kept = false;
  try {
    const drafted = await draft(dir, input, host, last);
    kept = "share" in drafted;
    return drafted;
  } finally {
    if (!kept) await rm(dir, { recursive: true, force: true });
  }
}

/** The id the files add as: a runbook's own, or a panel's folder. */
export async function itemIn(folder: string): Promise<ShareItem> {
  const manifest = await readFile(join(folder, "runbook.json"), "utf8").catch(() => undefined);
  if (manifest === undefined) return { kind: "panel", id: basename(folder).toLowerCase() };
  try {
    const { id } = JSON.parse(manifest) as { id?: unknown };
    if (typeof id === "string") return { kind: "runbook", id };
  } catch {
    // The check below names what is wrong with it.
  }
  return { kind: "runbook", id: basename(folder).toLowerCase() };
}

async function draft(
  dir: string,
  input: DraftInput,
  host: DraftHost,
  last: LastShare | undefined,
): Promise<Drafted> {
  const { github, registry } = host;
  const source = resolve(input.folder);
  const { kind, id } = await itemIn(source);
  const idRead = listingSchema.shape.id.safeParse(id);
  if (!idRead.success)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return refused(`"${id}" cannot name a listing: it ${idRead.error.issues[0]?.message}.`);
  const account = await github.account();
  const files = join(dir, "files", id);
  await copyPlainTree(source, files);

  const listed = await readRegistry(dir, registry, id);
  if (listed.unread)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return refused(`The registry's file for "${id}" could not be read. Try again later.`);
  const words = publicWords(input, listed.before);
  if ("refusals" in words) return words;
  const place = await placeOf(listed.dir, input, id, kind, listed.before, account, github);
  if ("refusals" in place) return place;
  const { repository, folder, parent } = place;

  // Named as the repository is, since a panel at a repository's top takes its id from that name.
  const bare = join(dir, `${repository.name}.git`);
  await makeRepository(bare);
  if (parent) await fetchBranch(bare, `${account.login}/${repository.name}`, repository.branch);
  const was = parent ? await filesAt(bare, parent, folder) : new Map<string, string>();
  // A listing no link of the app's knows was last level at its newest version.
  const listedAt = listed.before && newestListed(listed.before);
  const level = last ?? (listedAt && { commit: listedAt.commit, files: null, private: [] });
  const built =
    parent && level && repository.id !== undefined
      ? await onGitHubs(
          { bare, parent, folder, files },
          kind,
          input,
          level,
          host,
          repository.id,
          listed.before,
        )
      : undefined;
  if (built && "refusals" in built) return built;
  if (!built && input.note) await writeNote(files, kind, input.note);
  const tree = await treeFiles(files);
  // i18n-exempt: served to the crewmate as the share command's refusal
  const commit = await commitTree(
    bare,
    { ...(parent ? { parent } : {}), ...(folder ? { folder } : {}), files: tree },
    versionMessage(
      words.name,
      listed.before ? await versionIn(files, kind) : undefined,
      input.note,
    ),
    account,
    host.now(),
  );
  const verdict = await checkShare(
    { repository: bare, commit, ...(folder ? { folder } : {}) },
    files,
    {
      builtinRunbooksDir: host.builtinRunbooksDir,
      held: host.held,
      login: account.login,
      meantPublic: input.meantPublic,
      words: [words.name, words.description, id, repository.name].join("\n"),
    },
  );
  if (!verdict.pass) return verdict;
  // A panel at a repository's top is named by the repository, so a rename there gives its files another id.
  if (verdict.id !== id)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return refused(
      `In ${account.login}/${repository.name} the files add as "${verdict.id}", not "${id}".`,
      `Its repository was renamed. Name it back with ${appTool("github_write")}, PATCH /repos/${account.login}/${repository.name} with {"name":"${id}"}: it waits for the captain's yes. Then draft again.`,
    );

  const listing: DraftListing = {
    id,
    kind: verdict.kind,
    name: words.name,
    description: words.description,
    author: account.login,
    repository: repositoryAddress(`${account.login}/${repository.name}`),
    ...(repository.id === undefined ? {} : { repositoryId: repository.id }),
    ...(folder ? { folder } : {}),
    license: words.license,
    versions: [
      ...(listed.before?.versions ?? []),
      {
        version: verdict.version,
        commit,
        listedOn: new Date(host.now()).toISOString().slice(0, 10),
      },
    ],
  };
  const wrong = listingRefusals(listing, listed.before, account);
  if (wrong.length > 0) return { refusals: wrong };
  const shown = sharedFiles(tree, was);
  return {
    ...(built ? { behind: built.behind } : {}),
    share: {
      change: "list",
      login: account.login,
      dir,
      registry,
      listing,
      before: listed.blob,
      repository: {
        name: repository.name,
        creates: repository.id === undefined,
        branch: repository.branch,
        ...(parent ? { parent } : {}),
      },
      files: shown.files,
      ...(shown.removed.length > 0 ? { removed: shown.removed } : {}),
      ...(built
        ? { version: { ...built.version, ...(words.reworded ? { reworded: true } : {}) } }
        : {}),
      ...(verdict.meantPublic.length > 0 ? { meantPublic: verdict.meantPublic } : {}),
      ...(await agreementOf(github, registry, account)),
    },
  };
}

type PublicWords = { name: string; description: string; license: string; reworded: boolean };

/** The words everyone reads: as given, else the listing's own, which a version keeps. */
function publicWords(
  { name, description, license }: DraftInput,
  before: Listing | null,
): PublicWords | { refusals: ListingRefusal[] } {
  const words = {
    name: name ?? before?.name,
    description: description ?? before?.description,
    license: license ?? before?.license,
  };
  const missing = Object.entries(words).flatMap(([flag, said]) => (said ? [] : [`--${flag}`]));
  if (missing.length > 0)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return { refusals: [{ why: `A first share needs ${missing.join(", ")}.` }] };
  const given = words as Omit<PublicWords, "reworded">;
  const reworded =
    before !== null &&
    (["name", "description", "license"] as const).some((word) => given[word] !== before[word]);
  return { ...given, reworded };
}

/** The commit everyone reads on GitHub, which the next version's crewmate reads too. */
function versionMessage(name: string, version: string | undefined, note: string | undefined) {
  // i18n-exempt: a commit's own words, public with the files
  const subject = `Share ${name}${version ? ` ${version}` : ""}`;
  return note ? `${subject}\n\n${note}` : subject;
}

/** Why the listing may not replace the one there now, in the schema's and the registry's own words. */
function listingRefusals(
  listing: DraftListing,
  before: Listing | null,
  account: Account,
): ListingRefusal[] {
  const read = listingSchema.safeParse({ repositoryId: UNMADE, ...listing });
  if (!read.success)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return read.error.issues.map((issue) => ({
      why: `the listing's ${issue.path.join(".") || "words"} ${issue.message}.`,
    }));
  const words = changeRefusals({
    id: listing.id,
    listing: read.data,
    before,
    author: account.login,
  });
  return words.map((why) => ({ why }));
}

async function agreementOf(github: ShareGitHub, registry: string, account: Account) {
  const agreement = await github.agreement(registry);
  const accepted = await github.accepted(registry, account, agreement.version);
  return accepted ? {} : { agreement };
}

type Place = {
  repository: { name: string; id?: number; branch: string };
  folder?: string;
  parent?: string;
};

/** The repository the files go to, and the folder there, so nothing else the author keeps in it is touched. */
async function placeOf(
  registryDir: string,
  input: DraftInput,
  id: string,
  kind: "panel" | "runbook",
  before: Listing | null,
  account: Account,
  github: ShareGitHub,
): Promise<Place | { refusals: ListingRefusal[] }> {
  const bad = (why: string, fix?: string) => ({ refusals: [{ why, ...(fix ? { fix } : {}) }] });
  let held: Repository | undefined;
  if (before) {
    held = await github.repositoryById(before.repositoryId);
    if (!held || held.owner.id !== account.id)
      // i18n-exempt: served to the crewmate as the share command's refusal
      return bad(
        `"${id}" is already listed from a repository ${account.login} does not own.`,
        "Give the panel's folder, or the runbook, another id.",
      );
    if (input.repository && input.repository.toLowerCase() !== held.name.toLowerCase())
      // i18n-exempt: served to the crewmate as the share command's refusal
      return bad(`"${id}" is listed from ${held.fullName}, and a listing keeps its repository.`);
  } else {
    const name = input.repository ?? id;
    // i18n-exempt: served to the crewmate as the share command's refusal
    if (!REPOSITORY_NAME.test(name)) return bad(`"${name}" cannot name a GitHub repository.`);
    held = await github.repository(`${account.login}/${name}`);
    if (!held) {
      const top = kind === "runbook" || name.toLowerCase() === id;
      return { repository: { name, branch: "main" }, ...(top ? {} : { folder: id }) };
    }
    if (held.owner.id !== account.id)
      // i18n-exempt: served to the crewmate as the share command's refusal
      return bad(`${held.fullName} belongs to another account.`, "Name another repository.");
  }
  if (held.private)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return bad(
      `${held.fullName} is private, and a listing's files are public.`,
      "Name another repository; the app never makes a private one public.",
    );
  const branches = await remoteBranches(registryDir, held.fullName);
  const parent = branches.get(held.defaultBranch);
  if (!parent && branches.size > 0)
    // i18n-exempt: served to the crewmate as the share command's refusal
    return bad(`${held.fullName} has no ${held.defaultBranch} branch to add the files to.`);
  const top = async () =>
    (kind === "runbook" || held.name.toLowerCase() === id) &&
    (!parent || (await holdsAtTop(registryDir, held, kind, id)));
  const folder = before ? before.folder : (await top()) ? undefined : id;
  return {
    repository: { name: held.name, id: held.id, branch: held.defaultBranch },
    ...(folder ? { folder } : {}),
    ...(parent ? { parent } : {}),
  };
}

/**
 * Whether the repository's top already is this item, as after a first share
 * its review refused: the corrected files replace those, never sit beside them.
 * Everything else at that top goes, and a browser extension's or web app's own
 * manifest.json is no panel, so only the app's own manifest under this account counts.
 */
async function holdsAtTop(
  dir: string,
  { fullName, defaultBranch, owner }: Repository,
  kind: "panel" | "runbook",
  id: string,
): Promise<boolean> {
  const tip = await fetchBranch(dir, fullName, defaultBranch);
  const text = await textAt(dir, tip, kind === "panel" ? "manifest.json" : "runbook.json");
  try {
    const manifest: unknown = JSON.parse(text ?? "null");
    if (kind === "runbook") return runbookManifestSchema.safeParse(manifest).data?.id === id;
    const maker = personalManifestSchema.safeParse(manifest).data?.name;
    return maker?.toLowerCase() === owner.login.toLowerCase();
  } catch {
    return false;
  }
}

/** Taking one's own listing back: the same listing, marked withdrawn by its author, and no files. */
export async function draftWithdrawal(root: string, id: string, host: DraftHost): Promise<Drafted> {
  const { github, registry } = host;
  // i18n-exempt: served to the crewmate as the share command's refusal
  if (!listingSchema.shape.id.safeParse(id).success) return refused(`"${id}" is no listing's id.`);
  const dir = join(root, randomUUID());
  let kept = false;
  try {
    const account = await github.account();
    const listed = await readRegistry(dir, registry, id);
    // i18n-exempt: served to the crewmate as the share command's refusal
    if (!listed.before) return refused(`Nothing is listed as "${id}".`);
    const listing = { ...listed.before, withdrawn: { reason: "author" as const } };
    const wrong = listingRefusals(listing, listed.before, account);
    if (wrong.length > 0) return { refusals: wrong };
    const agreement = await agreementOf(github, registry, account);
    kept = true;
    return {
      share: {
        change: "withdraw",
        login: account.login,
        dir,
        registry,
        listing,
        before: listed.blob,
        ...agreement,
      },
    };
  } finally {
    if (!kept) await rm(dir, { recursive: true, force: true });
  }
}
