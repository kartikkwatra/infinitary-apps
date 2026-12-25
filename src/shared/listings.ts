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
