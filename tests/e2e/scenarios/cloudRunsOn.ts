import type { Scenario } from "../mockProvider";
import { contextRepos } from "../providerRequest";
import { planCritique } from "./planCritique";

/** A first mate turn carrying it files one task whose own Runs on names a cloud sandbox. */
// e2e-typed-words: the words a person types to start this scripted task, not a copy of the product's.
export const CLOUD_TASK_MARKER = "run it in a cloud sandbox:";

/** Files the asked task in its project, as the person's words on that one task have it. */
export const cloudTask: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const title = new RegExp(`${CLOUD_TASK_MARKER} ([^"\\\\]+)`).exec(latestUserTail)?.[1]?.trim();
    const project = contextRepos(body).find(([name]) => title?.includes(name))?.[1];
    if (!title || !project) return undefined;
    return {
      calls: [
        {
          name: "spawn_crewmate",
          args: {
            title,
            goal: title,
            user_words: `${CLOUD_TASK_MARKER} ${title}`,
            repo_id: project,
            leave_merging_to_project: true,
            shape: { rigor_ask: "quick", runs_on_ask: "cloud" },
          },
        },
      ],
    };
  };

/** `planCritique`'s plan, made in this project instead of the personal workspace, which leaves no computer. */
export const planIn =
  (project: string): Scenario =>
  () => {
    const plan = planCritique();
    return (request) => {
      const answer = plan(request);
      if (!answer || !("calls" in answer)) return answer;
      return {
        ...answer,
        calls: answer.calls.map((call) =>
          call.name === "spawn_crewmate"
            ? { ...call, args: { ...call.args, repo_id: project } }
            : call,
        ),
      };
    };
  };
