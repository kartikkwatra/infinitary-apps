import { z } from "zod";
import { PERSONAL_ID_MAX_LENGTH, PERSONAL_ID_PATTERN } from "./personal/manifest";

/**
 * One panel or runbook in the public registry: the one owner of what its
 * listing file holds, read by the app and by the registry's own checks
 * (docs/personal-panels.md, "Listing for others"). A listing points at
 * files in their author's public GitHub repository and never holds them:
 * each version names one commit, so what was checked is what is added.
 */

/** Control characters, line breaks and the marks that reorder text, any of which could make a line read as another. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text === text.trim() && !HIDDEN_CHARACTERS.test(text), {
      message: "must be one line of plain words with no space at either end",
    });

/** Every commit is whole: a short one could come to name another. */
export const listingCommitSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "must be a commit's whole 40 characters, in lowercase");

/** A folder inside the repository, `/` between its parts. */
export const listingFolderSchema = z
  .string()
  .max(200)
  .refine(
    (folder) =>
      !HIDDEN_CHARACTERS.test(folder) &&
      !folder.includes("\\") &&
      folder
        .split("/")
        .every((part) => part && ![".", "..", ".git", "node_modules"].includes(part)),
    { message: "must be a folder inside the repository, such as panels/clock" },
  );

/** GitHub's own rule: letters, digits and single hyphens, never at an end. */
const LOGIN = "[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}";

const listingVersionSchema = z.strictObject({
  /** The author's number: a panel's has three parts, a runbook's may be as short as "1". */
  version: z
    .string()
    .max(40)
    .regex(/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/, 'must be a version number, such as "1.0.0"'),
  commit: listingCommitSchema,
  /** The day it was listed, as `2026-12-23`. */
  listedOn: z.iso.date(),
});

/**
 * Why a listing was withdrawn: it did harm, its author took it back, or its
 * repository or commit is gone.
 */
export const LISTING_WITHDRAWN_REASONS = ["harmful", "author", "gone"] as const;

export const listingSchema = z.strictObject({
  id: z
    .string()
    .max(PERSONAL_ID_MAX_LENGTH)
    .regex(PERSONAL_ID_PATTERN, 'must be lowercase words joined by hyphens, such as "tokyo-clock"'),
  kind: z.enum(["panel", "runbook"]),
  name: line(60),
  description: line(200),
  /** The author's GitHub login. */
  author: z.string().regex(new RegExp(`^${LOGIN}$`), "must be a GitHub login"),
  repository: z
    .string()
    .regex(
      new RegExp(`^https://github\\.com/${LOGIN}/(?!\\.{1,2}$)(?!.*\\.git$)[A-Za-z0-9._-]{1,100}$`),
      "must be a GitHub repository's address, such as https://github.com/octocat/clock",
    ),
  /** GitHub's number for the repository, which a new repository under the same address does not share. */
  repositoryId: z.int().positive(),
  /** The folder that holds it, when it is not at the repository's top. */
  folder: listingFolderSchema.optional(),
  /** Its licence's SPDX name, such as `MIT`. */
  license: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9][A-Za-z0-9.+-]*(?: (?:OR|AND|WITH) [A-Za-z0-9][A-Za-z0-9.+-]*)*$/, {
      message: 'must be a licence\'s SPDX name, such as "MIT"',
    }),
  versions: z
    .array(listingVersionSchema)
    .min(1)
    .refine((versions) => new Set(versions.map((one) => one.version)).size === versions.length, {
      message: "must list each version number once",
    }),
  withdrawn: z.strictObject({ reason: z.enum(LISTING_WITHDRAWN_REASONS) }).optional(),
});

export type Listing = z.infer<typeof listingSchema>;

/**
 * The registry branch's `index.json`: every listing, withdrawn ones included, so a reader learns of
 * a withdrawal. The registry's workflow writes it (scripts/registry/rules.mjs, `indexText`).
 */
export const listingIndexSchema = z.strictObject({
  version: z.literal(1),
  listings: z.array(listingSchema),
});

/**
 * What an index holds for this version of the app: each listing it can read, or null for an index
 * of a version it does not know. One listing written some later way hides no other, and an id two
 * listings claim names neither, since nothing says which was meant.
 */
export function readListingIndex(value: unknown): Listing[] | null {
  const index = z
    .looseObject({ version: z.literal(1), listings: z.array(z.unknown()) })
    .safeParse(value);
  if (!index.success) return null;
  const read = index.data.listings.flatMap((one) => {
    const listing = listingSchema.safeParse(one);
    return listing.success ? [listing.data] : [];
  });
  const claims = new Map<string, number>();
  for (const { id } of read) claims.set(id, (claims.get(id) ?? 0) + 1);
  return read.filter(({ id }) => claims.get(id) === 1);
}

/** The version an add takes: the registry only ever adds one after the last (scripts/registry/rules.mjs). */
export function newestListed(listing: Listing): Listing["versions"][number] {
  return listing.versions[listing.versions.length - 1] as Listing["versions"][number];
}

/**
 * How the last ask of the public index went: `ready`; `out-of-reach`, no answer; `unreadable`, an
 * answer this version of the app cannot read. Either of the last two keeps the listings read before.
 */
export const LISTINGS_STATES = ["ready", "out-of-reach", "unreadable"] as const;

export const listingsViewSchema = z.object({
  state: z.enum(LISTINGS_STATES),
  /** When the listings here were read, or null when none ever were. */
  readAt: z.number().nullable(),
  listings: z.array(listingSchema),
});

export type ListingsView = z.infer<typeof listingsViewSchema>;

/** Where an added item was listed, as its record keeps it. */
export const addedListingSchema = z.object({
  id: z.string(),
  version: z.string(),
  author: z.string(),
  /** GitHub's number for the repository, which a rename keeps. */
  repositoryId: z.number(),
  folder: z.string().optional(),
});

export type AddedListing = z.infer<typeof addedListingSchema>;
