# A workflow read takes many runs

INF-18531 measured who used GitHub's hourly calls: two reviews of the same week read about 3,300 finished runs one at a time and filled the whole hour.
The captain chose its first cut, "Make reading old runs cheap, and make bulk reading wait"; this is the first half.

## What a crewmate now reads

- read_workflow's `runId` takes one run id or up to 50, and its title says so: "Repeat; up to 50".
  On commands the call template shows it as `--run-id`'s placeholder.
  Home: the field's title in `READ_WORKFLOW_TOOL` (`src/core/pi/forgeTools.ts`).
- The field's description adds when to do it and what it costs: several finished runs that were listed first take one request together where each alone takes two, a run not listed or read before costs one more, each answers as it would alone, and a job's log takes one run id.
  Home: the field's description.
- The tool's description points there: "List several finished runs, then read them in one call (runId)."

A read of one run is unchanged.
The first mate's prompt and tools are unchanged beyond the help row named below; it does not hold this tool.

The commands block for a crewmate holding every bridged tool keeps its size, so the call templates stay under their cap of 920: `--run-id` grows by 13 characters and `--job-id` gives 13 back.
On tools, the tool's description shrinks and its field descriptions grow, since Antigravity counts the first against its budget and carries the second in its instructions (`src/core/antigravity/toolBudget.ts`).
There the tool counts 462 where it counted 488, so every crewmate tool still fits the 17,000 the list may take.

A verb's help now gives the whole shape of any field that takes one item or a list, so `--run-id` names its limit of 50 there.
The first mate's fields of that kind read the same way, such as `string | string[] (items at least 1)` in place of `string or string[]`.

## Altered sentences

From `node scripts/served-sentences.ts`, in the prompt and the call template alike:

- Before: `infinitary-forge-axi workflow --run-id <runId> ...`.
  After: `infinitary-forge-axi workflow --run-id "<Repeat; up to 50>" ...`.
  Kept: the flag still takes a run id, and now says it can be repeated.
- Before: `[--job-id <Job whose log to read; omit for a short run read.>]`.
  After: `[--job-id <Job id for its log; omit for the run>]`.
  Kept: the flag names the job whose log is read, and leaving it out reads the run.

In read_workflow's description, each kept on the field it governs:

- Before: jobId with save true saves the job's whole log as a text file in your evidence folder: search it there rather than paging.
  After: removed.
  Kept: in `save`'s description, in place of "Save the job's whole log to search, not page"; the tool's description says "save keeps the whole log".
- Before: jobId alone reads run/version, steps and numbered log lines from 1-based offset (default 1), up to limit and 20,000 chars (nextOffset continues; offset/limit need jobId).
  After: jobId alone reads run/version, steps and numbered log lines from offset, up to limit and 20,000 chars; save keeps the whole log.
  Kept: the base, the default, nextOffset and the need for jobId, in `offset`'s description.
- Before: GitHub runId is an Actions run; GitLab is pipeline/job; Bitbucket is build number and 1-based step.
  After: removed.
  Kept: in `runId`'s description.
