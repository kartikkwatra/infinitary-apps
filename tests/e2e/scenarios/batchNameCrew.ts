import { NAME_TASK_OPENS, ON_BATCHES_NAMED } from "../../../src/core/orchestrator/batchNameTasks";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { MOCK_GITHUB_STORY, preparedRevision, prepareMockStory } from "./changeStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

/**
 * Hermetic replay for INF-23525, the two tasks the app files itself around a project's new batch
 * branch name, not a claim that a live model obeys: a crewmate that reads the brief the app wrote
 * changes the workflow's branch list as the brief says, pushes, prepares its story and puts up its
 * merge card. It reads both names and the file from that brief alone.
 */
export const BATCH_WORKFLOW = ".github/workflows/ci.yml";

/** The workflow whose pushes start a project's checks, on batch branches of each of `names`. */
export const batchWorkflow = (...names: string[]) =>
  `on:\n  push:\n    branches: [${names.map((name) => `"${name}**"`).join(", ")}]\n`;

/** A name change's checked title: its merge card's title and its commit's subject. */
export const addedNameTitle = (name: string) => `ci: run the checks on ${name} branches`;
export const removedNameTitle = (name: string) => `ci: stop naming ${name} branches`;

/** A name as these journeys choose it, which ends in a mark, so the full stop after it is not its own. */
const NAME = "(\\S+[/-])";
const ADDS = new RegExp(NAME_TASK_OPENS.add("\\S+", NAME, NAME));
const REMOVES = new RegExp(NAME_TASK_OPENS.remove("\\S+", NAME, NAME));

export const batchNameCrew: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const { user, results, pending } = mergeShellTurn(body, ON_BATCHES_NAMED);
    const adds = ADDS.exec(user);
    const removes = REMOVES.exec(user);
    const names = adds ?? removes;
    if (!names?.[1] || !names[2] || !user.includes(`- ${BATCH_WORKFLOW}`)) return undefined;
    if (pending) return { text: "" };
    const [, first, second] = names;
    const title = adds ? addedNameTitle(second) : removedNameTitle(first);
    const text = adds ? batchWorkflow(first, second) : batchWorkflow(second);
    const steps: ScriptedCall[] = [
      mergeShellCall(
        body,
        `printf '%s' '${text}' > ${BATCH_WORKFLOW} && git commit -am "${title}" && git push --quiet origin HEAD && git rev-parse main HEAD`,
      ),
      prepareMockStory(title, results[0], {
        ...MOCK_GITHUB_STORY,
        why: ["The checks should run on every batch."],
        whatChanged: ["The workflow's branch list names the batches in use."],
        before: ["The workflow named other batch branches."],
        after: ["The workflow names the batches in use."],
      }),
      {
        name: "open_change",
        args: { title, presentation: preparedRevision(results.join("\n")) },
      },
      { name: "check_change", args: {} },
      {
        name: "emit_card",
        args: {
          title,
          presentation: preparedRevision(results.join("\n")),
          actions: [
            {
              id: "merge",
              label: "Merge",
              default: true,
              effect: { kind: "merge", after: "close" },
            },
          ],
        },
      },
      {
        name: "report",
        args: { text: "The workflow's branch list is changed and its merge card is up." },
      },
    ];
    const next = steps[results.length];
    return next ? { calls: [next] } : { text: "Ready." };
  };
