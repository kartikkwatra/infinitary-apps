import type { MergeWay } from "@shared/batches";
import {
  ForgeAllowanceSpent,
  ForgeBaseMoved,
  type ForgeChange,
  ForgeError,
  type ForgeSkipMerge,
  isFullCommitId,
  type MergeAnswer,
  unconfirmedMerge,
} from "../../forge";
import { labelOf, numbered } from "./pulls";

/** GitHub documents its asynchronous merge, the call every merge goes through, at this version. */
const ASYNC_MERGE_API_VERSION = "2026-03-10";
/** How long the app waits before each read of an asynchronous merge's result; after the last it calls the result unknown. */
const ASYNC_MERGE_READ_DELAYS_MS = [250, 500, 1000, 2000, 3000, 4000];
/** How long the app waits before each further read of the repository's activity for a rebase merge GitHub has not listed yet. */
const ACTIVITY_READ_DELAYS_MS = [250, 500, 1000];

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

type AsyncMergeJson = {
  unconfirmed?: MergeAnswer["unconfirmed"];
  status?: string;
  details?: { uuid?: string; message?: string; sha?: string };
};

/** One entry of a repository's activity (`GET .../activity`), the fields a rebase merge's start reads. */
type ActivityJson = { before?: unknown; after?: unknown; activity_type?: unknown } | null;

/** What a merge needs of the project's forge; `repoPath` refuses a project whose address names no owner. */
export type GitHubMergeCalls = {
  place: string;
  repoPath: () => string;
  /** Refuses a contributor's fork, which merges nothing. */
  requireMaintainer: () => void;
  request: (method: string, path: string, body?: unknown, version?: string) => Promise<unknown>;
  /** The wait between reads of a merge's result; a test's stand-in skips it. */
  sleep?: (ms: number) => Promise<void>;
};

/** Merging a pull request on GitHub, within its rules or past them, and how a merge it took ended. */
export class GitHubMerges {
  constructor(private readonly calls: GitHubMergeCalls) {}

  /**
   * GitHub's asynchronous merge (`PUT .../merge-async`) with the version
   * guard and GitHub's own choice of action: a branch with a merge queue
   * takes the pull request into it, and any other branch merges it directly.
   * A merge queue takes the version alone, so a request it refuses for
   * naming a merge method or commit words is followed by one that names
   * neither. A GitHub that does not know the call (an Enterprise Server
   * before it) answers 404, or 400 for the API version the call is
   * documented at, before anything is sent on, and gets the direct merge.
   * A rebase merge's answer also names where the branch stood before it
   * (`rebaseStart`).
   */
  async putIn(
    change: ForgeChange,
    headSha: string,
    way: MergeWay | undefined,
  ): Promise<MergeAnswer> {
    const answer = await this.merge(change, headSha, way);
    if (way !== "rebase" || !answer.sha) return answer;
    return { ...answer, ...(await this.rebaseStart(answer.sha)) };
  }

  /** The merge `putIn` sends, as GitHub answers it. */
  private async merge(
    change: ForgeChange,
    headSha: string,
    way: MergeWay | undefined,
  ): Promise<MergeAnswer> {
    this.calls.requireMaintainer();
    // The project's merges are read before every merge (`mergeWays`), never assumed.
    if (!way)
      throw new ForgeError(
        "refused",
        `no merge this project allows was read before merging ${labelOf(change)}`,
        true,
      );
    const number = numbered(change);
    const path = `${this.calls.repoPath()}/pulls/${number}/merge`;
    // `sha` is GitHub's "match head commit" guard: the merge is refused if
    // the change moved on after its checks were read.
    const body = {
      sha: headSha,
      merge_method: way,
      // A rebase merge writes no commit of its own: each change keeps its own.
      ...(way === "rebase"
        ? {}
        : {
            commit_title: change.squashSubject ?? change.title ?? "",
            commit_message: change.squashMessage ?? change.body ?? "",
          }),
    };
    const first = await this.asyncMerge(number, body, {
      ordinary: true,
      direct: () => this.putInDirect(change, path, body),
    });
    if (first && "direct" in first) return first.direct;
    // A merge queue merges its own way and writes its own commit words, and
    // GitHub refuses a request to one that names either: a result that
    // failed, with nothing sent on. The version alone then goes to the
    // queue by name, an action that takes it into the queue or refuses it
    // and can never merge it another way.
    const reading =
      first?.status === "failed" && /\bmerge queue\b/i.test(first.details?.message ?? "")
        ? await this.asyncMerge(
            number,
            { sha: headSha, merge_action: "merge_queue" },
            { ordinary: true },
          )
        : first;
    if (reading?.unconfirmed) return { unconfirmed: reading.unconfirmed };
    if (reading?.status === "merged")
      return reading.details?.sha ? { sha: reading.details.sha } : {};
    if (reading?.status === "enqueued") return { queued: true };
    if (reading?.status === "failed") {
      const said = reading.details?.message ?? "";
      const what = notMerged(number, said);
      throw /^Base branch was modified\b/i.test(said)
        ? new ForgeBaseMoved(what)
        : new ForgeError("refused", what);
    }
    // Still running when the reads ended: unknown, so the pull request is read before anything
    // else and the merge is never sent again at this version. Its id is kept, so a later read
    // asks GitHub how it ended (`mergeTaskFailed`).
    const uuid = reading?.details?.uuid;
    return unconfirmedMerge(
      // i18n-exempt: served to the crewmate in the merge answer, stays English
      `${this.calls.place} had not finished merging ${labelOf(change)} when the app stopped reading`,
      uuid ? mergeTaskOf(number, uuid) : undefined,
    );
  }

  /**
   * GitHub's word on a background merge it took and had not confirmed, read
   * by the reference its unconfirmed merge kept (`MergeAnswer.unconfirmed.mergeTask`,
   * `<N>/<id>`): its result's own words when it failed, as the merge would
   * have answered them had the result been read in time, so nothing went in.
   * Undefined while it runs and once it merged or went into the merge queue.
   * Null once GitHub no longer keeps that result: GitHub keeps one 24 hours
   * after its most recent update and then answers 404 for its id, so the id
   * says nothing more. A reference that does not name this pull request is
   * never asked about.
   */
  async mergeTaskFailed(number: number, task: string): Promise<string | null | undefined> {
    const kept = /^(\d+)\/(.+)$/.exec(task);
    if (!kept?.[2] || Number(kept[1]) !== number) return undefined;
    let reading: AsyncMergeJson | null;
    try {
      reading = (await this.calls.request(
        "GET",
        `${this.asyncMergePath(number)}/${encodeURIComponent(kept[2])}`,
        undefined,
        ASYNC_MERGE_API_VERSION,
      )) as AsyncMergeJson | null;
    } catch (caught) {
      if (caught instanceof ForgeError && caught.failure === "not-found") return null;
      throw caught;
    }
    return reading?.status === "failed"
      ? notMerged(number, reading.details?.message ?? "")
      : undefined;
  }

  /**
   * Where the branch stood before a rebase merge GitHub just made, from
   * GitHub's own record of it in the repository's activity: the `pr_merge`
   * entry whose new commit is `sha`. A rebase merge writes each of the pull
   * request's commits again and GitHub's answer names only the last, so
   * this start is what lets project files count every commit it landed
   * (docs/project-files.md, "Which text runs"). A merge queue's entry is
   * never taken, since it can carry other pull requests' commits. The merge
   * already went in, so a read that fails, or a listing that still lacks it
   * after the last wait, leaves the start out rather than failing the merge;
   * the merge's last commit then counts alone.
   */
  private async rebaseStart(sha: string): Promise<Pick<MergeAnswer, "from">> {
    for (const delay of [0, ...ACTIVITY_READ_DELAYS_MS]) {
      if (delay) await (this.calls.sleep ?? sleep)(delay);
      let listed: unknown;
      try {
        listed = await this.calls.request(
          "GET",
          `${this.calls.repoPath()}/activity?activity_type=pr_merge`,
        );
      } catch {
        return {};
      }
      if (!Array.isArray(listed)) return {};
      const entry = (listed as ActivityJson[]).find(
        (one) => one?.activity_type === "pr_merge" && one.after === sha,
      );
      if (entry)
        return typeof entry.before === "string" && isFullCommitId(entry.before)
          ? { from: entry.before }
          : {};
    }
    return {};
  }

  /** The direct merge (`PUT .../merge`), for a GitHub without the asynchronous one. */
  private async putInDirect(change: ForgeChange, path: string, body: object): Promise<MergeAnswer> {
    const answer = (await this.calls.request("PUT", path, body)) as {
      merged?: boolean;
      sha?: string;
      message?: string;
    } | null;
    // A 200 is not a merge on its own: GitHub says it merged, or it did not.
    if (answer?.merged !== true) {
      throw new ForgeError(
        "refused",
        `GitHub did not confirm the merge of ${labelOf(change)}${answer?.message ? `: ${answer.message}` : ""}`,
      );
    }
    return answer.sha ? { sha: answer.sha } : {};
  }

  /**
   * Send one asynchronous merge and read its result by the id GitHub
   * returns until it is no longer pending or the reads end. Sent once: a
   * result the app could not read in time is unknown, never a reason to
   * send again. `ordinary` marks a merge within the rules, whose request
   * GitHub may answer with a merge of that pull request still running;
   * `direct` is the merge for a GitHub that does not know the call.
   */
  private async asyncMerge(
    number: number,
    body: object,
    how: { ordinary: true; direct: () => Promise<MergeAnswer> },
  ): Promise<AsyncMergeJson | { direct: MergeAnswer } | null>;
  private async asyncMerge(
    number: number,
    body: object,
    how?: { ordinary: true },
  ): Promise<AsyncMergeJson | null>;
  private async asyncMerge(
    number: number,
    body: object,
    how?: { ordinary: true; direct?: () => Promise<MergeAnswer> },
  ): Promise<AsyncMergeJson | { direct: MergeAnswer } | null> {
    const path = this.asyncMergePath(number);
    let reading: AsyncMergeJson | null;
    try {
      reading = (await this.calls.request(
        "PUT",
        path,
        body,
        ASYNC_MERGE_API_VERSION,
      )) as AsyncMergeJson;
    } catch (caught) {
      if (!(caught instanceof ForgeError)) throw caught;
      // A GitHub that does not know the call, or the version it is documented
      // at (an Enterprise Server that supports only an older version answers
      // 400 "... is not a supported version"), sent nothing on.
      const unknown =
        caught.failure === "not-found" ||
        /^GitHub answered 400 [^:]*: .*\b(?:API version|is not a supported version)\b/i.test(
          caught.message,
        );
      if (how?.direct && unknown) return { direct: await how.direct() };
      // A merge of this pull request is still running there: its outcome is
      // read, not sent again. A version that moved is GitHub's verdict instead.
      if (
        how?.ordinary &&
        /^GitHub answered 409 /.test(caught.message) &&
        !/: Head branch was modified\b/i.test(caught.message)
      )
        throw new ForgeError("transient", caught.message);
      throw caught;
    }
    for (const delay of ASYNC_MERGE_READ_DELAYS_MS) {
      const uuid = reading?.status === "pending" ? reading.details?.uuid : undefined;
      if (!uuid) break;
      await (this.calls.sleep ?? sleep)(delay);
      try {
        reading = (await this.calls.request(
          "GET",
          `${path}/${encodeURIComponent(uuid)}`,
          undefined,
          ASYNC_MERGE_API_VERSION,
        )) as AsyncMergeJson | null;
      } catch (caught) {
        // A result GitHub no longer keeps leaves the outcome unknown, like one still pending.
        if (caught instanceof ForgeError && caught.failure === "not-found") break;
        // So does a read GitHub failed, such as its server error: the merge it took may still
        // land, so it is never sent again at this version (#1941). A sign-in or a spent
        // rate limit refusal keeps its own kind, so the caller still waits for it.
        if (
          caught instanceof ForgeError &&
          caught.failure === "transient" &&
          !(caught instanceof ForgeAllowanceSpent)
        )
          return unconfirmedMerge(
            // i18n-exempt: served to the crewmate in the merge answer, stays English
            `${this.calls.place} took the merge and its result could not be read: ${caught.message}`,
            mergeTaskOf(number, uuid),
          );
        throw caught;
      }
    }
    return reading;
  }

  private asyncMergePath(number: number): string {
    return `${this.calls.repoPath()}/pulls/${number}/merge-async`;
  }

  /**
   * GitHub's asynchronous merge (`PUT .../merge-async`) with squash, the
   * version guard, a direct merge and `bypass_rules`, then its result by
   * the id GitHub returns. Sent once: a result the app could not read in
   * time is unknown, never a reason to send again.
   */
  async putInSkippingRules(change: ForgeChange, headSha: string): Promise<ForgeSkipMerge> {
    this.calls.requireMaintainer();
    const reading = await this.asyncMerge(numbered(change), {
      sha: headSha,
      merge_method: "squash",
      merge_action: "direct_merge",
      bypass_rules: true,
      commit_title: change.squashSubject ?? change.title ?? "",
      commit_message: change.squashMessage ?? change.body ?? "",
    });
    if (reading?.unconfirmed) return { status: "unknown", message: reading.unconfirmed.message };
    const message = reading?.details?.message ?? "";
    if (reading?.status === "merged") {
      return reading.details?.sha
        ? { status: "merged", sha: reading.details.sha }
        : { status: "merged" };
    }
    if (reading?.status === "failed") {
      return { status: "failed", message: message || `${this.calls.place} did not merge it` };
    }
    return {
      status: "unknown",
      message:
        reading?.status === "enqueued"
          ? `${this.calls.place} put it in a merge queue instead of merging it`
          : `${this.calls.place} had not finished the merge when the app stopped reading`,
    };
  }
}

/** GitHub's background merge's id, kept with the pull request it merges (`mergeTaskFailed`). */
function mergeTaskOf(number: number, uuid: string): string {
  return `${number}/${uuid}`;
}

/** GitHub's own refusal of a background merge, as its result says it. */
function notMerged(number: number, said: string): string {
  return `GitHub did not merge #${number}${said ? `: ${said}` : ""}`;
}
