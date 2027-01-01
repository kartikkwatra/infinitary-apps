/**
 * The one step of GitHub's review that may write (docs/outside-intake.md, "Reviewed on GitHub"), with
 * no model and no key. It writes nothing while `GITHUB_REVIEWS` is off, in this run's version or on
 * main now. Else it reads each pull request again and writes only while everything on it is as it
 * was when the change was read, and only the text the deciding script hashed.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ACCEPTED } from "../../intake-labels.mjs";
import { applyDisposition, readMark } from "../../triage-mark.mjs";
import { GITHUB_REVIEWS, readReviewsSetting, SETTING_FILE } from "../sending.mjs";
import { hashOf } from "../shadow/gate.mjs";
import { SET_ASIDE, turnReader } from "../turn-facts.mjs";
import { whoseTurn } from "../whose-turn.mjs";
import { stateOf } from "./thread.mjs";

/** GitHub asks for at least a second between writes that notify people. */
const PAUSE_MS = 1_500;
/** A post still unanswered then may have landed, so it is never sent again. */
const WRITE_TIMEOUT_MS = 60_000;
const COMMENTS = new Set(["request", "pass", "accept", "answer"]);

/** Every open outside pull request with what happened on it, as ./list.ts takes them. */
export async function savePulls({ github, context, core, crewmateLine }) {
  const { owner, repo } = context.repo;
  const { items, failed, points } = await turnReader({ github, owner, repo, crewmateLine }).open({ pullsOnly: true });
  for (const { number, why } of failed) core.info(`#${number}: ${why}`);
  core.info(`Query points spent on the list: ${points.spent}; left this hour: ${points.left}.`);
  return { items };
}

/**
 * What may be written for one decision, from what GitHub says now: `comment`, `wait` or `skip` with
 * why. `on` is whether both versions of the setting are on, `item` the pull request read again or
 * null once it closed, and `state` its state now.
 */
export function settle({ decision, on, item, state, now }) {
  const skip = (why) => ({ do: "skip", why });
  if (!on) return skip("the setting is off");
  if (!COMMENTS.has(decision.outcome) && decision.outcome !== "wait") return skip("there is nothing to write");
  if (!item?.pull) return skip("it is closed or not intake's to answer");
  if (item.head !== decision.head) return skip("it has a newer version");
  if (state !== decision.state) return skip("something happened on it since it was read");
  if (item.pull.base !== "main") return skip("it does not target main");
  if (item.facts.draftedAt !== null) return skip("it is a draft");
  if (!item.pull.requiredPass) return skip("a required check has not passed");
  if (item.pull.passed || item.pull.passedByGitHub || item.pull.approved) return skip("a review passed it already");
  if (whoseTurn(item.facts, now).turn !== "us") return skip("it is its author's turn");
  if (decision.firstYes === item.labels.includes(ACCEPTED)) return skip("its first yes was given or taken back");
  if (decision.outcome === "wait") return { do: "wait" };
  if (typeof decision.body !== "string" || decision.passed !== hashOf(decision.body)) return skip("its text is not the one the deciding script hashed");
  return { do: "comment" };
}

/** Settles each decision in turn through actions/github-script's `github` client. */
export async function postReviews({ github, context, core, decisions, crewmateLine, setting = GITHUB_REVIEWS, now = Date.now, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const { owner, repo } = context.repo;
  const outcomes = [];
  if (!setting) {
    core.info("GitHub's reviews write nothing: the setting is off.");
    return outcomes;
  }
  const reader = turnReader({ github, owner, repo, crewmateLine });
  const settingOnMain = async () => {
    const { data } = await github.rest.repos.getContent({ owner, repo, path: SETTING_FILE, ref: "main" });
    return readReviewsSetting(Buffer.from(data.content, "base64").toString("utf8"));
  };
  let stopped = null;
  for (const decision of decisions) {
    const { number } = decision;
    if (stopped) {
      outcomes.push({ number, outcome: "left", failed: true, why: stopped });
      continue;
    }
    try {
      const target = { owner, repo, pull_number: number, per_page: 100 };
      const item = await reader.one(number);
      const [comments, reviews, inline] = await Promise.all([
        github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 }),
        github.paginate(github.rest.pulls.listReviews, target),
        github.paginate(github.rest.pulls.listReviewComments, target),
      ]);
      const state = item && stateOf({ item, comments, reviews, inline });
      const step = settle({ decision, on: await settingOnMain(), item, state, now: now() });
      if (step.do === "skip") {
        outcomes.push({ number, outcome: "skipped", failed: false, why: step.why });
        continue;
      }
      const issue = { number, state: "open", pull_request: {}, labels: item.labels.map((name) => ({ name })) };
      if (step.do === "wait") {
        // The reaction is the fact that says these words answer nothing; the recheck of whose turn it is reads it.
        for (const { id, where } of decision.words)
          if (where === "comment") await github.rest.reactions.createForIssueComment({ owner, repo, comment_id: id, content: SET_ASIDE });
        await applyDisposition({ github, owner, repo, issue, disposition: "changes-requested" });
        outcomes.push({ number, outcome: "waits on its author", failed: false });
      } else {
        await github.rest.issues.createComment({ owner, repo, issue_number: number, body: decision.body, request: { retries: 0, signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) } });
        // A workflow's comment starts no workflow, so its marks are applied here, the first yes before anything it leads to.
        if (decision.firstYes) await applyDisposition({ github, owner, repo, issue, disposition: "accepted" });
        const disposition = readMark(decision.body);
        const labels = decision.firstYes ? [ACCEPTED] : item.labels;
        if (disposition && disposition !== "accepted") await applyDisposition({ github, owner, repo, issue: { ...issue, labels: labels.map((name) => ({ name })) }, disposition });
        outcomes.push({ number, outcome: `posted: ${decision.outcome}`, failed: false });
      }
    } catch (error) {
      outcomes.push({ number, outcome: "failed", failed: true, why: `GitHub answered ${error?.status ?? "nothing in time"}` });
      // GitHub answers so to a writer it asks to slow down: every further write would only lengthen the wait.
      if (error?.status === 403 || error?.status === 429) stopped = "GitHub refused or limited an earlier write";
    }
    await pause(PAUSE_MS);
  }
  return outcomes;
}

/** The workflow's step: `file` holds the decisions, and the outcomes go to `out`. */
export async function postRun({ github, context, core, file, out }) {
  const { decisions } = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { decisions: [] };
  const outcomes = await postReviews({ github, context, core, decisions });
  writeFileSync(out, `${JSON.stringify({ outcomes }, null, 2)}\n`);
  for (const { number, outcome, why } of outcomes) core.info(`#${number}: ${outcome}${why ? ` (${why})` : ""}`);
  const failed = outcomes.filter((each) => each.failed).length;
  if (failed > 0) core.setFailed(`${failed} of ${outcomes.length} pull requests went wrong; each is named above.`);
}
