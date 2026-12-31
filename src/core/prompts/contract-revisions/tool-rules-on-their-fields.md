# Tool rules sit on the field they govern

The tool list a crewmate is served stood at 16,954 of the 17,000 it may take, so a change that added a few words to one tool failed the size check only once it met others in a batch.
This revision makes room by moving words, not by dropping a rule.

## What a crewmate now reads

A rule about one field is said in that field's description instead of the tool's own.
Every word is still served: in the tool's schema, in the command's `--help --full`, and, for a program that counts a tool's schema, in the instructions beside the list.

- `check_change`: what a declaration may say and how a repair settles sit on `declaration`, the evidence an absence of checks needs on `absentChecks`, and where a merge past branch rules names its review on `pull`.
- `open_change`: the read-back of a replaced description sits on `body`, and what replacing a saved story keeps on `around`.
- `github_read`: the size limits and the next page's path sit on `fields`, which makes an answer smaller.
  Its description keeps the path's format, so `path` stays the example alone, which a command's short help shows whole.
- `github_write`: the shape of your project's paths sits on `path`.
- `download_artifact`: `list`, `files`, `file` and `offset` each say their own part of one long sentence.
- `report`: how long an ask may be sits on `needs_firstmate`.

The first mate's prompt and its own tools are unchanged.

The list measures 16,437 where it measured 16,954, which leaves 563 under the same ceiling of 17,000.
By tool: `check_change` 1,284 to 1,096, `github_read` 442 to 363, `github_write` 647 to 553, `download_artifact` 365 to 301, `report` 865 to 813, `open_change` 413 to 373.

## Altered sentences

From `node scripts/served-sentences.ts`.
Each is moved to the field it governs unless it says otherwise, and none is dropped.

In `check_change`'s description:

- Before: Declare only flake, settled or answered (with headSha and evidence); settle at repair's headSha with repairId and outcome, explaining renamed jobs.
  After: removed.
  Kept: word for word, first in `declaration`'s description.
- Before: absentChecks records positive no-CI evidence from trusted default-branch policy and local gate (with pull or on your PR; time, history or missing workflows prove nothing).
  After: removed.
  Kept: in `absentChecks`' description, starting "Records positive no-CI evidence".
- Before: A merge past branch rules names its review on a card without presentation; a saved-story merge card gives presentation and omits review (pull selected it); otherwise put pull's review id in the merge effect (after closes or continues the task).
  After: removed.
  Kept: word for word, last in `pull`'s description.

In `open_change`'s description:

- Before: body replaces the description and is read back.
  After: removed.
  Kept: in `body`'s description, "on an open change it replaces the description and is read back."
- Before, in `body`'s description: The description, on a host that keeps one; on an open change it replaces the description.
  After: The description, on a host that keeps one; on an open change it replaces the description and is read back.
  Kept: whole, with the sentence above added.
- Before: Saved-story replacement preserves surrounding text (edit with around).
  After: removed.
  Kept: in `around`'s description, "Saved-story replacement preserves that surrounding text."

In `github_read`'s description:

- Before: Requests and answers are capped at 256 KiB, per_page (pagelen on Bitbucket, limit on Bitbucket Data Center) at 100.
  Oversized answers are refused, a list cut to the largest page that fits.
  nextPath, when given, is the next page's path.
  After: removed.
  Kept: all three word for word in `fields`' description; `github_write`'s description still says they apply there.

In `github_write`'s description:

- Before: Your project: /repos/{owner}/{repo}/... on GitHub, /projects/<url-encoded group/name>/... on GitLab or /repositories/{workspace}/{repo_slug}/... on Bitbucket (/rest/api/latest/projects/{KEY}/repos/{slug}/... on Bitbucket Data Center).
  After: removed.
  Kept: word for word in `path`'s description, which had none.
- Before: body is JSON text; file sends a release file.
  After: removed.
  Kept: a repeat; `body`'s and `file`'s own descriptions say it.

In `download_artifact`'s description:

- Before: On GitHub, list true lists files (filtered by files, paged by offset); files alone saves paths/folders as a ZIP (<=64 MiB packed); file alone verifies and unpacks one exact member into evidence (even >64 MiB; never combine with list/files/offset).
  After: On GitHub, list, files or file reads inside an artifact.
  Kept: each part on `list`, `files` and `file`; `offset` now also says it counts files from 1 and that nextOffset continues.

In `report`'s description:

- Before: needs_firstmate, waiting_for and a waiting reason deliver up to 4000 characters each; a longer one arrives cut with its counts; your report keeps it whole.
  After: removed.
  Kept: word for word, last in `needs_firstmate`'s description.
