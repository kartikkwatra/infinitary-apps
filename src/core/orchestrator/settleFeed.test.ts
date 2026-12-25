import { inLanguage } from "@shared/i18n/current";
import { englishOf, wordSaid } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import { HEAD, PR, settleWorld, TASK } from "../../../tests/helpers/settleHarness";
import { ActivityStore } from "../storage/activityStore";
import { seedTask } from "../tasks/seedTask";
import { recentFeed } from "../tasks/taskFeed";
import { readinessStops } from "./mergeHostState";
import { withdrawnOutcome } from "./mergeOutcome";
import { settleFeedSaid } from "./settleService";

// INF-7274's review: a local merge refused because the default branch is
// open in another folder keeps its plain line as a fact, worded in the
// language of whoever reads the feed, not the one the app spoke when it
// refused.
describe("a refused local merge's feed line", () => {
  const refusal = {
    ok: false,
    text: "Cannot merge: main is checked out at /work/video-script; switch that folder to another branch first.",
    problem:
      "main is checked out at /work/video-script; switch that folder to another branch first.",
  };

  it("saves English beside it and words German where it is read, whatever the app spoke then", () => {
    const fact = inLanguage("de", () => settleFeedSaid("land", refusal));
    if (typeof fact === "string") throw new Error(`expected a fact, got "${fact}"`);
    expect(englishOf(fact)).toBe(
      "Cannot merge: the branch it merges into is open in another folder - switch that folder to another branch first",
    );
    expect(inLanguage("de", () => wordSaid(fact))).toBe(
      "Zusammenführen nicht möglich: der Branch, in den es zusammengeführt wird, ist in einem anderen Ordner geöffnet – wechsle dort zuerst zu einem anderen Branch",
    );
  });
});

// The captain chose, on INF-4883's review, that the line after a merge past
// the branch rules say what it went past in every shipped language. A merge
// that keeps its task open shows its line through the task's note, so the
// note keeps the merge's own fact, as a merged close does.
describe("a merge that keeps its task open", () => {
  it("shows the merge's own line in Activity, worded in the reader's language", () => {
    const world = settleWorld();
    world.settle.finishContinued(TASK, undefined, {
      ok: true,
      text: "Merged #23 on GitHub with failed checks.",
      line: "Merged #23 on GitHub with failed checks",
      lineSaid: { m: "mergedChangeWithFailedChecks", a: { change: "#23", place: "GitHub" } },
      continued: true,
    });
    const line = recentFeed(world.tasks, new ActivityStore(world.db), 50).find((each) =>
      each.text.includes("#23"),
    );
    expect(line?.text).toBe("Merged #23 on GitHub with failed checks");
    const said = line?.said;
    if (!said) throw new Error(`the line saved no fact: ${line?.text}`);
    expect(inLanguage("de", () => wordSaid(said))).toBe(
      "#23 auf GitHub mit fehlgeschlagenen Überprüfungen zusammengeführt",
    );
  });
});

// The ask, a follow-up to outside issue #1408: the app's own merge of a pull
// request, refused by a hold, showed that hold in English in every language.
// Each case holds the merge while its request is out, as the last look finds
// it, and reads the Activity line that the refusal saved.
describe("the app's own merge of a pull request that a hold refuses", () => {
  type World = ReturnType<typeof settleWorld>;

  async function refusedLine(hold: (world: World) => void) {
    const world = settleWorld();
    world.live.autonomy = true;
    world.merge = async (_guard, boundary) => {
      hold(world);
      const refusal = boundary?.beforeDispatch(HEAD);
      return refusal
        ? withdrawnOutcome(refusal)
        : { ok: true, text: `Merged #${PR} on GitHub.`, receipt: { head: HEAD } };
    };
    const answer = await world.settle.reportCardSettle(
      TASK,
      "merge-pr",
      undefined,
      undefined,
      undefined,
      "app",
    );
    const line = recentFeed(world.tasks, new ActivityStore(world.db), 50).find((each) =>
      each.text.startsWith("Cannot merge"),
    );
    if (!line?.said) throw new Error(`the line saved no fact: ${line?.text ?? "no line"}`);
    const said = line.said;
    return { answer, english: line.text, german: inLanguage("de", () => wordSaid(said)) };
  }

  it.each<[string, (world: World) => void, string, string]>([
    [
      "a question about it opened",
      (world) =>
        world.cards.put({
          id: "card-question",
          taskId: TASK,
          author: "crewmate",
          priority: 1,
          title: "Which meter reads first?",
          meta: TASK,
          body: "<p>Which meter reads first?</p>",
          actions: [
            { id: "left", label: "The left one", default: true },
            { id: "right", label: "The right one" },
          ],
          status: "ready",
          createdAt: 1_000,
        }),
      "Cannot merge: a question about it is waiting for your answer - answer it, or press Merge yourself",
      "Zusammenführen nicht möglich: eine Frage dazu wartet auf deine Antwort – beantworte sie oder führe sie selbst zusammen",
    ],
    [
      "its crewmate started working",
      (world) => {
        world.live.runtime = "streaming";
      },
      "Cannot merge: its crewmate is still working - press Merge once it finishes",
      "Zusammenführen nicht möglich: ihr Crewmitglied arbeitet noch – führe sie zusammen, sobald es fertig ist",
    ],
    [
      "its project's settings changed",
      (world) => world.repos.configure("project", { rigor: "reviewed" }),
      "Cannot merge: its settings changed while it was merging - press Merge to try again",
      "Zusammenführen nicht möglich: ihre Einstellungen haben sich während des Zusammenführens geändert – führe sie erneut zusammen",
    ],
    [
      "it was set to ask first",
      (world) => {
        world.live.autonomy = false;
      },
      "Cannot merge: this merge is yours to decide - press Merge on its card",
      "Zusammenführen nicht möglich: über dieses Zusammenführen entscheidest du – führe sie auf ihrer Karte zusammen",
    ],
  ])("names the hold in the reader's language when %s", async (_case, hold, english, german) => {
    const line = await refusedLine(hold);
    expect(line.answer.ok).toBe(false);
    expect(line.english).toBe(english);
    expect(line.german).toBe(german);
  });

  it("names the part it waits on by its key", async () => {
    let key = "";
    const line = await refusedLine((world) => {
      key = seedTask(world.tasks, {
        id: "meter-part",
        title: "Calibrate the second meter",
        parentId: TASK,
        status: "queued",
      }).key;
    });
    expect(key).not.toBe("");
    expect(line.english).toContain(key);
    expect(line.german).toContain(key);
    expect(line.german).toMatch(/^Zusammenführen nicht möglich: /);
  });

  it("words the host's own hold in the reader's language, naming the host", () => {
    const { plain, plainSaid } = readinessStops("git.example.com").blocked;
    const fact = settleFeedSaid("merge-pr", {
      ok: false,
      text: "Cannot merge yet: git.example.com reads !71 as blocked.",
      plain,
      plainSaid,
    });
    if (typeof fact === "string") throw new Error(`expected a fact, got "${fact}"`);
    expect(englishOf(fact)).toBe(
      "Cannot merge: git.example.com holds it for a required review or another rule on the main branch",
    );
    expect(inLanguage("de", () => wordSaid(fact))).toBe(
      "Zusammenführen nicht möglich: git.example.com hält sie für ein erforderliches Review oder eine andere Regel auf dem Hauptbranch zurück",
    );
  });
});
