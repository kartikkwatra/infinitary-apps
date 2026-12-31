import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Core } from "@core/index";
import { SharedCopies } from "@core/listings/sharedCopies";
import { blobOf } from "@core/listings/shareTree";
import { commitLiveTurn } from "@core/orchestrator/personalCommit";
import { seedTask } from "@core/tasks/seedTask";
import { cardNewVersionChanged, cardNewVersionSharing } from "@shared/i18n/messages.generated";
import type { ShareAskFacts } from "@shared/listingShare";
import { STUB_LOGIN } from "../e2e/githubStub";
import { listing } from "../e2e/listedItems";
import { PHONE_MADE } from "./phoneSettings";

const VERSION = "1.1.0";

/**
 * INF-21958's approved plan, question 2 ("The card that shows your finished
 * change also has Share new version"): the note of a crewmate that changed the
 * runbook the settings home lists as shared (`PHONE_MADE.shared`). The share
 * and the crewmate's saved turn go through the app's own code, so the phone is
 * told of the offer as it is on a person's computer. Answers the note's title,
 * the runbook's id and the two lines its card may say.
 */
export async function raiseNewVersionCard(
  core: Core,
  clearPhoneCards: (core: Core) => Promise<void>,
): Promise<{ title: string; item: string; changed: string; sharing: string }> {
  await clearPhoneCards(core);
  const { id, name } = PHONE_MADE.shared;
  const { sharedCopies, personal, supervisor, tasks } = core.services;
  if (!(sharedCopies instanceof SharedCopies)) throw new Error("This home links no shared copies");
  const folder = join(core.paths.personalWorkspaceDir, "runbooks", id);
  const changing = seedTask(tasks, {
    id: "phone-new-version",
    title: "Add a rollback step to the release checklist",
    status: "idle",
  });
  const from = await sharedCopies.drafting(changing.id, undefined, id);
  if (!from) throw new Error("The settings home holds no runbook to share");
  const shared: ShareAskFacts = {
    own: { item: from.item, state: from.state },
    change: "list",
    login: STUB_LOGIN,
    dir: folder,
    registry: "infinitary-labs/community",
    listing: listing({
      id,
      kind: "runbook",
      name,
      author: STUB_LOGIN,
      repository: `https://github.com/${STUB_LOGIN}/${id}`,
      versions: [{ version: VERSION, commit: "b".repeat(40), listedOn: "2026-12-12" }],
    }),
    before: null,
    repository: { name: id, creates: false, branch: "main" },
    files: readdirSync(folder).map((path) => {
      const bytes = readFileSync(join(folder, path));
      return { path, blob: blobOf(bytes), bytes: bytes.length, change: "new" };
    }),
  };
  sharedCopies.sent(shared, Date.now());
  writeFileSync(join(folder, "guide.md"), "Name who rolls the release back, and how.\n");
  const saved = await commitLiveTurn(
    { options: { tasks } } as unknown as Parameters<typeof commitLiveTurn>[0],
    changing as unknown as Parameters<typeof commitLiveTurn>[1],
    "The release checklist names who rolls a release back.",
    personal as unknown as Parameters<typeof commitLiveTurn>[3],
  );
  if (!saved) throw new Error("The crewmate's change was not saved");
  const title = "The release checklist has a rollback step";
  supervisor.cards.emitCrewmateCard(
    changing.id,
    {
      id: "new-version-note",
      title,
      body: "<p>The checklist now asks who rolls the release back, and how.</p>",
      actions: [],
    },
    changing.title,
    "Opus 5.5",
    "on Mac mini",
  );
  supervisor.cards.closeOut({ kind: "crewmate", taskId: changing.id }, "idle");
  supervisor.cards.flushBroadcast();
  return {
    title,
    item: id,
    changed: cardNewVersionChanged({ name, version: VERSION }),
    sharing: cardNewVersionSharing({ name }),
  };
}
