import { createHash } from "node:crypto";
import type { LiveValidation } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import { arrange, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { stageChangePresentation } from "../pi/changePresentation";
import { recordValidation } from "../tasks/liveValidation";

// A Careful change whose checks each ran under one standing direction was
// refused at prepare: the record keeps one approval per check, each quoting
// the direction's words, and the saved story counted them toward its 60,000
// limit, though the author cannot shorten them and the pull request never
// shows them. The fixture is that record's shape: 46 checks, one direction.
const EARLIER = "0d4e8f2a9c1b7e6d5f3a2c8b4e9d1f7a6c5b3e2d";
const direction = {
  card: "d:sandbox-checks",
  revision: 1,
  at: 2,
  words:
    "Real-app checks. Run every real-app check in the sandbox set aside for this pull request, never on a work computer. Start the sandbox with its one-hour stop timer, use only its disposable database and the shared test sign-in, and keep every outgoing request blocked except the local app and the browser it drives. Before each start, read the webhook subscriptions by count and host only, turn off any that are active, and confirm none remain. Seed only the organizations, projects and catalogs the check needs, give each a made-up homeowner, and remove them with the seed tool when the check ends. Never change a role, a membership, a subscription, a trial or an organization setting on a tenant the sandbox already holds. A check that needs a paid provider, a real lender, a real upload or a live document service stops before that step and says what it could not reach. Save screenshots, request logs and downloaded files with personal lines removed, and name each by the scenario it proves. When a check fails, stop the app and the browser, keep the sandbox as it is for the builder, and report the failing step with its evidence. When it passes, stop the app and the browser, release the sandbox, and confirm it reads stopped with no owner. Spend no more than normal sandbox time on one run, and ask before any run that would cost more. A validator who did not write the change runs each check, on the reviewed commit, with a fresh browser session for every viewer it compares. Compare the seller view, the signed-out view and every downloaded document against the pricing response, and record any figure a document leaves out rather than adding it. Count a result only when the screen, the saved project and the response agree, and say which of them a stand-in replaced.",
};
const ids = Array.from({ length: 46 }, (_, n) => `proposal-${n + 1}`);
const action = (id: string) =>
  `Open ${id} as the seller and as a signed-out visitor, and compare its totals with the pricing response.`;
const transcript = Buffer.from("Seller and visitor totals matched the pricing response.\n");
const digest = createHash("sha256").update(transcript).digest("hex");
const log = {
  id: "sandbox-session",
  description: "The sandbox browser session's request log",
  digest,
  bytes: transcript.length,
  file: `${TASK}-${digest}.txt`,
};

/** Every check approved under the direction at `approvedAt`, then run and reviewed at HEAD. */
function approvedProof(approvedAt: string): LiveValidation {
  let proof = recordValidation(
    undefined,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "Each proposal's totals must agree for both viewers.",
      scenarios: ids.map((id) => ({
        id,
        source: "The change keeps a saved charge on the proposal.",
        importance: "required" as const,
        action: action(id),
        expected: "Both viewers show the same totals as the pricing response.",
        adverse: "A viewer drops or adds a charge.",
        environment: "The pull request's sandbox with its disposable data.",
        signal: "Screenshots and the pricing response agree.",
        boundary: "The proposal pages and the pricing service",
        resources: "One private sandbox for this pull request, with the shared test sign-in.",
        cost: "Normal sandbox time with its one-hour stop timer.",
      })),
    },
    { head: approvedAt, deviceId: null, at: 1 },
  );
  for (const id of ids)
    proof = recordValidation(
      proof,
      {
        kind: "request",
        request: {
          kind: "check",
          id: `check-${id}`,
          head: approvedAt,
          scenario: id,
          allowance: direction.card,
        },
      },
      { head: approvedAt, deviceId: null, at: 2, allowances: [direction] },
    );
  proof = recordValidation(
    proof,
    {
      kind: "run",
      id: "both-viewers",
      head: HEAD,
      scenarioRevision: 1,
      completion: "complete",
      verdict: "go",
      reason: "Every proposal's totals agreed for both viewers.",
      observations: ids.map((scenario) => ({
        scenario,
        result: "pass" as const,
        live: true,
        actual: "Both viewers matched the pricing response.",
        evidence: [log.id],
        standIns: [],
        unproven: [],
        attempted: [],
      })),
      evidence: [log],
    },
    { head: HEAD, deviceId: null, at: 3, allowances: [direction] },
  );
  const revision = proof.runs.at(-1)?.revision ?? 0;
  return recordValidation(
    proof,
    {
      kind: "review",
      head: HEAD,
      revision,
      code: "clear",
      coverage: "complete",
      coverageReason: "The scenarios cover every proposal the change reaches.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "Read the change and the kept session log.",
    },
    {
      head: HEAD,
      deviceId: null,
      at: 4,
      reviewer: "reviewer",
      assignment: { head: HEAD, revision, scenarioRevision: 1, effects: [] },
    },
  );
}

const evidence = "Both viewers matched the pricing response.";
const rows = (words: string) => ids.map((id) => ({ id, scenario: action(id), evidence: words }));
const occurrences = (text: string, part: string) => text.split(part).length - 1;
// The description escapes Markdown punctuation, so a search reads it as the page shows it.
const asShown = (markdown: string) => markdown.replace(/\\(.)/g, "$1");

describe("a story whose validation record holds many check approvals", () => {
  it.each([
    ["recorded at this version", HEAD],
    ["carried from an earlier version", EARLIER],
  ])(
    "prepares with approvals %s, lists each on the merge card and leaves them out of the pull request",
    async (_case, approvedAt) => {
      const at = await arrange();
      seedDelivery(at.tasks, TASK, { liveValidation: approvedProof(approvedAt) });
      const staged = await stageChangePresentation(
        { ...at.draft, validationRows: rows(evidence) },
        { taskId: TASK, worktree: at.worktree, dir: at.media },
      );
      const revision = await at.service.prepare(TASK, staged, at.forge);
      const saved = at.tasks.delivery.changePresentation(TASK)?.revisions.at(-1);
      expect(saved?.liveValidation?.approvals).toHaveLength(ids.length);
      expect(JSON.stringify(saved).length).toBeGreaterThan(60_000);
      await at.publish(revision);
      const description = asShown(at.open.mock.calls[0]?.[0].body ?? "");
      expect(occurrences(description, evidence)).toBe(ids.length);
      expect(description).not.toContain(direction.words);
      const card = (await at.service.completion(TASK, revision, HEAD)).body;
      expect(occurrences(card, direction.words)).toBe(ids.length);
    },
  );

  it("still refuses a story whose own validation words pass the limit", async () => {
    const at = await arrange();
    seedDelivery(at.tasks, TASK, { liveValidation: approvedProof(HEAD) });
    // The saved story holds each public row twice, as written and in the table the home
    // fills from it, so 46 rows of about 700 characters fit the draft and not the story.
    const staged = await stageChangePresentation(
      {
        ...at.draft,
        validationRows: rows(`${evidence} `.repeat(16)),
      },
      { taskId: TASK, worktree: at.worktree, dir: at.media },
    );
    await expect(at.service.prepare(TASK, staged, at.forge)).rejects.toThrow(
      "The story exceeds 60,000 UTF-16 code units of JSON",
    );
    expect(at.tasks.delivery.changePresentation(TASK)?.revisions ?? []).toEqual([]);
  });
});
