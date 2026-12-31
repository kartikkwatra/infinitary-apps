import { describe, expect, it } from "vitest";
import { type Route, type Seen, stub } from "../../../../../tests/helpers/githubForgeStub";
import { BATCH_CHECK, type ForgeChange } from "../../forge";

/**
 * INF-23853: the forge keeps merging, a branch's rules, the old team queue's files, project
 * listing and pull request answers in owners behind its methods (docs/forge.md, "The kinds"),
 * split out with no behavior lost. Each case is what the forge answered before the split.
 */

const REPO = "/repos/octo/meter";
const HEAD = "c7e9d1f3b5a79d1c7e2a4b6f8091a3c5e7d9f1b3";
const MERGED = "4d6f8a0c1e3a5c7e9b1d3f5a7c9e1b3d5f7a9c2b";
const BEFORE = "1a3c5e7092b4d6f8a0c2e4061b3d5f7092a4c6e8";
const MERGE = `PUT ${REPO}/pulls/23/merge-async`;
const RESULT = `GET ${REPO}/pulls/23/merge-async/6f1c-42`;
const PENDING = { status: "pending", details: { uuid: "6f1c-42" } };

const CHANGE: ForgeChange = {
  number: 23,
  url: "https://github.com/octo/meter/pull/23",
  branch: "inf/meter",
  headSha: HEAD,
  title: "fix: correct meter",
  body: "Why",
};
const { title: _title, body: _body, ...WORDLESS } = CHANGE;
const { number: _number, ...UNNUMBERED } = CHANGE;

const says =
  (json: unknown, status = 200): Route =>
  () => ({ status, json });
const refuses = (status: number, message: string) => says({ message }, status);
/** One answer for each call in turn, the last one again after that. */
const inTurn = (...answers: Route[]): Route => {
  let call = 0;
  return (seen) => (answers[Math.min(call++, answers.length - 1)] as Route)(seen);
};
const urls = (seen: Seen[]) => seen.map((request) => request.url);
const failed = (message?: string) => says({ status: "failed", details: { message } });

describe("merging within the rules", () => {
  it("names the pull request, or its branch, when no way to merge was read, and sends nothing", async () => {
    const { forge, seen } = await stub({});
    await expect(forge.putIn(CHANGE, HEAD, undefined)).rejects.toMatchObject({
      failure: "refused",
      beforeSend: true,
      message: "no merge this project allows was read before merging #23",
    });
    await expect(forge.putIn(UNNUMBERED, HEAD, undefined)).rejects.toMatchObject({
      message: "no merge this project allows was read before merging inf/meter",
    });
    await expect(forge.putIn(UNNUMBERED, HEAD, "squash")).rejects.toMatchObject({
      failure: "unsupported",
      message: "inf/meter has no pull request number on GitHub",
    });
    expect(seen).toEqual([]);
  });

  it("sends empty commit words for a change with none, and answers a merge GitHub names no commit for", async () => {
    const { forge, seen } = await stub({ [MERGE]: says({ status: "merged" }) });
    expect(await forge.putIn(WORDLESS, HEAD, "merge")).toStrictEqual({});
    expect(seen.map((request) => request.body)).toEqual([
      { sha: HEAD, merge_method: "merge", commit_title: "", commit_message: "" },
    ]);
  });

  it("looks for no start of a rebase GitHub names no commit for", async () => {
    const { forge, seen } = await stub({ [MERGE]: says({ status: "merged" }) });
    expect(await forge.putIn(CHANGE, HEAD, "rebase")).toStrictEqual({});
    expect(seen).toHaveLength(1);
  });

  it("takes a finished merge at once, though its answer names an id and the merge queue", async () => {
    const sleeps: number[] = [];
    const { forge, seen } = await stub(
      {
        [MERGE]: says({
          status: "merged",
          details: { uuid: "6f1c-42", sha: MERGED, message: "Merged past the merge queue" },
        }),
      },
      sleeps,
    );
    expect(await forge.putIn(CHANGE, HEAD, "squash")).toStrictEqual({ sha: MERGED });
    expect(seen).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("reads a running merge six times, waiting longer each time, then keeps its id", async () => {
    const sleeps: number[] = [];
    const { forge, seen } = await stub({ [MERGE]: says(PENDING), [RESULT]: says(PENDING) }, sleeps);
    expect(await forge.putIn(CHANGE, HEAD, "squash")).toEqual({
      unconfirmed: {
        message: "GitHub had not finished merging #23 when the app stopped reading",
        mergeTask: "23/6f1c-42",
      },
    });
    expect(sleeps).toEqual([250, 500, 1000, 2000, 3000, 4000]);
    expect(seen).toHaveLength(7);
  });

  it.each([
    ["with no id", { status: "pending" }],
    ["with nothing", undefined],
  ])("keeps no id for a merge GitHub answered %s", async (_how, json) => {
    const { forge } = await stub({ [MERGE]: says(json) }, []);
    const answer = await forge.putIn(CHANGE, HEAD, "squash");
    expect(answer.unconfirmed?.message).toBe(
      "GitHub had not finished merging #23 when the app stopped reading",
    );
    expect(answer.unconfirmed?.mergeTask).toBeUndefined();
  });

  it("stops reading once GitHub no longer keeps the result", async () => {
    const sleeps: number[] = [];
    const { forge } = await stub({ [MERGE]: says(PENDING) }, sleeps);
    expect((await forge.putIn(CHANGE, HEAD, "squash")).unconfirmed).toEqual({
      message: "GitHub had not finished merging #23 when the app stopped reading",
      mergeTask: "23/6f1c-42",
    });
    expect(sleeps).toEqual([250]);
  });

  it.each([
    ["a server error", refuses(502, "Bad Gateway"), "unconfirmed"],
    ["an ended sign-in", refuses(401, "Bad credentials"), "sign-in"],
    [
      "a spent rate limit",
      () => ({
        status: 403,
        json: { message: "API rate limit exceeded" },
        headers: { "x-ratelimit-remaining": "0" },
      }),
      "permission",
    ],
  ] satisfies [string, Route, string][])(
    "tells %s while reading the result apart",
    async (_why, result, answer) => {
      const { forge } = await stub({ [MERGE]: says(PENDING), [RESULT]: result }, []);
      const reading = forge.putIn(CHANGE, HEAD, "squash");
      if (answer === "unconfirmed")
        expect(await reading).toEqual({
          unconfirmed: {
            message:
              "GitHub took the merge and its result could not be read: GitHub answered 502 to GET /repos/octo/meter/pulls/23/merge-async/6f1c-42: Bad Gateway",
            mergeTask: "23/6f1c-42",
          },
        });
      else await expect(reading).rejects.toMatchObject({ failure: answer });
    },
  );

  it("reads a merge still running there as unknown, on its queue request too", async () => {
    const running = refuses(409, "A merge is already in progress");
    const once = await stub({ [MERGE]: running });
    await expect(once.forge.putIn(CHANGE, HEAD, "squash")).rejects.toMatchObject({
      failure: "transient",
    });
    const queued = await stub({
      [MERGE]: inTurn(failed("Changes must be made through the merge queue"), running),
    });
    await expect(queued.forge.putIn(CHANGE, HEAD, "squash")).rejects.toMatchObject({
      failure: "transient",
    });
    expect(queued.seen.map((request) => request.body)).toEqual([
      {
        sha: HEAD,
        merge_method: "squash",
        commit_title: "fix: correct meter",
        commit_message: "Why",
      },
      { sha: HEAD, merge_action: "merge_queue" },
    ]);
  });

  it("names a merge GitHub gave no reason for refusing, now and when read later", async () => {
    const { forge, seen } = await stub({ [MERGE]: failed(), [RESULT]: failed() });
    await expect(forge.putIn(CHANGE, HEAD, "squash")).rejects.toMatchObject({
      failure: "refused",
      message: "GitHub did not merge #23",
    });
    expect(seen).toHaveLength(1);
    expect(await forge.mergeTaskFailed(23, "23/6f1c-42")).toBe("GitHub did not merge #23");
  });

  it.each([
    [{ merged: true, sha: MERGED }, { sha: MERGED }],
    [{ merged: true }, {}],
    [{ merged: false }, "GitHub did not confirm the merge of #23"],
    [
      { merged: false, message: "Not mergeable" },
      "GitHub did not confirm the merge of #23: Not mergeable",
    ],
  ])("reads the direct merge's answer %j as %j", async (json, answer) => {
    // An Enterprise Server without the asynchronous merge answers it 404.
    const { forge } = await stub({ [`PUT ${REPO}/pulls/23/merge`]: says(json) });
    const merging = forge.putIn(CHANGE, HEAD, "squash");
    if (typeof answer === "string")
      await expect(merging).rejects.toMatchObject({ failure: "refused", message: answer });
    else expect(await merging).toStrictEqual(answer);
  });

  it("really waits between reads, for a merge's result and a rebase's start", async () => {
    const activity = { activity_type: "pr_merge", before: BEFORE, after: MERGED };
    const { forge, seen } = await stub({
      [MERGE]: says(PENDING),
      [RESULT]: says({ status: "merged", details: { sha: MERGED } }),
      [`GET ${REPO}/activity`]: inTurn(says([]), says([activity])),
    });
    expect(await forge.putIn(CHANGE, HEAD, "rebase")).toEqual({ sha: MERGED, from: BEFORE });
    expect(seen).toHaveLength(4);
  });
});

describe("merging past the rules", () => {
  it.each([
    [
      "the squash words",
      { ...CHANGE, squashSubject: "fix: meter", squashMessage: "Read it right." },
      ["fix: meter", "Read it right."],
    ],
    ["its own words", CHANGE, ["fix: correct meter", "Why"]],
    ["no words", WORDLESS, ["", ""]],
  ] satisfies [string, ForgeChange, string[]][])(
    "sends one direct squash with %s",
    async (_which, change, [commit_title, commit_message]) => {
      const { forge, seen } = await stub({ [MERGE]: says({ status: "merged" }) });
      await forge.putInSkippingRules(change, HEAD);
      expect(seen.map((request) => request.body)).toEqual([
        {
          sha: HEAD,
          merge_method: "squash",
          merge_action: "direct_merge",
          bypass_rules: true,
          commit_title,
          commit_message,
        },
      ]);
    },
  );

  it.each([
    [
      { status: "merged", details: { sha: MERGED } },
      { status: "merged", sha: MERGED },
    ],
    [{ status: "merged" }, { status: "merged" }],
    [
      { status: "failed", details: { message: "Conflicts" } },
      { status: "failed", message: "Conflicts" },
    ],
    [{ status: "failed" }, { status: "failed", message: "GitHub did not merge it" }],
    [
      { status: "enqueued" },
      { status: "unknown", message: "GitHub put it in a merge queue instead of merging it" },
    ],
    [
      { status: "pending" },
      {
        status: "unknown",
        message: "GitHub had not finished the merge when the app stopped reading",
      },
    ],
  ])("reads %j as %j", async (json, answer) => {
    const { forge } = await stub({ [MERGE]: says(json) }, []);
    expect(await forge.putInSkippingRules(CHANGE, HEAD)).toStrictEqual(answer);
  });

  it("leaves a merge unknown when its result cannot be read, and refused when GitHub did", async () => {
    const lost = await stub({ [MERGE]: says(PENDING), [RESULT]: refuses(502, "Bad Gateway") }, []);
    expect(await lost.forge.putInSkippingRules(CHANGE, HEAD)).toEqual({
      status: "unknown",
      message:
        "GitHub took the merge and its result could not be read: GitHub answered 502 to GET /repos/octo/meter/pulls/23/merge-async/6f1c-42: Bad Gateway",
    });
    const refused = await stub({ [MERGE]: refuses(409, "A merge is already in progress") });
    await expect(refused.forge.putInSkippingRules(CHANGE, HEAD)).rejects.toMatchObject({
      failure: "refused",
    });
  });
});

describe("what a branch's rules say of a merge", () => {
  const rulesOf = (branch: string) => `GET ${REPO}/rules/branches/${branch}`;
  const page = (number: number) => `${REPO}/rules/branches/main?per_page=100&page=${number}`;
  /** A full page of rules that say nothing of a merge, as one large rule set lists them. */
  const FULL = Array.from({ length: 100 }, () => ({
    type: "file_path_restriction",
    ruleset_id: 7,
  }));

  it("reads each page and each rule set once, with what this sign-in may skip", async () => {
    const pull = (ruleset_id: number, allowed_merge_methods?: string[]) => ({
      type: "pull_request",
      ruleset_id,
      parameters: { allowed_merge_methods },
    });
    const pages = [
      [...FULL.slice(0, 98), pull(7, ["squash", "rebase"]), pull(7, ["merge", "rebase"])],
      [
        // Only a pull request rule lists methods, and only a queue's rule names its one way.
        { type: "update", ruleset_id: 8, parameters: { allowed_merge_methods: ["merge"] } },
        { type: "update", ruleset_id: 8, parameters: { merge_method: "SQUASH" } },
        pull(9),
        { type: "merge_queue", ruleset_id: 10 },
        { type: "merge_queue", ruleset_id: 11, parameters: { merge_method: "REBASE" } },
        { type: "deletion" },
      ],
    ];
    const set = (name: string | undefined, current_user_can_bypass: string) =>
      says({ name, current_user_can_bypass });
    const { forge, seen } = await stub({
      [rulesOf("release/1%20x")]: ({ url }) => ({
        json: pages[Number(new URL(url, "https://api.github.com").searchParams.get("page")) - 1],
      }),
      [`GET ${REPO}/rulesets/7`]: set("Protect releases", "always"),
      [`GET ${REPO}/rulesets/8`]: set("Freeze", "pull_requests_only"),
      [`GET ${REPO}/rulesets/9`]: set("Reviews", "exempt"),
      [`GET ${REPO}/rulesets/10`]: set("Queue", "never"),
      [`GET ${REPO}/rulesets/11`]: set(undefined, "sometimes"),
    });
    expect(await forge.branchRules("release/1 x")).toStrictEqual([
      {
        id: 7,
        name: "Protect releases",
        bypass: "always",
        rules: ["file_path_restriction", "pull_request"],
        mergeMethods: ["rebase"],
      },
      { id: 8, name: "Freeze", bypass: "pull_requests_only", rules: ["update"] },
      { id: 9, name: "Reviews", bypass: "exempt", rules: ["pull_request"] },
      { id: 10, name: "Queue", bypass: "never", rules: ["merge_queue"] },
      {
        id: 11,
        name: "rule set 11",
        bypass: null,
        rules: ["merge_queue"],
        mergeMethods: ["rebase"],
      },
      { id: 0, name: "an unnamed rule set", bypass: null, rules: ["deletion"] },
    ]);
    expect(urls(seen)).toEqual([
      `${REPO}/rules/branches/release/1%20x?per_page=100&page=1`,
      `${REPO}/rules/branches/release/1%20x?per_page=100&page=2`,
      ...[7, 8, 9, 10, 11].map((id) => `${REPO}/rulesets/${id}`),
    ]);
  });

  it("reads five pages and refuses a branch with more", async () => {
    const set = {
      [`GET ${REPO}/rulesets/7`]: says({ name: "Main", current_user_can_bypass: "never" }),
    };
    const five = await stub({
      ...set,
      [rulesOf("main")]: inTurn(...Array.from({ length: 4 }, () => says(FULL)), says([])),
    });
    expect(await five.forge.branchRules("main")).toHaveLength(1);
    expect(urls(five.seen).slice(0, 5)).toEqual([1, 2, 3, 4, 5].map(page));
    const more = await stub({
      ...set,
      [rulesOf("main")]: inTurn(...Array.from({ length: 6 }, () => says(FULL)), says([])),
    });
    await expect(more.forge.branchRules("main")).rejects.toMatchObject({
      failure: "refused",
      message: "GitHub holds this branch to more rules than the app reads.",
    });
    expect(urls(more.seen)).toEqual([1, 2, 3, 4, 5].map(page));
  });

  it.each([
    [{ required_approving_review_count: 1 }, true],
    [{ required_approving_review_count: 0 }, false],
    [{ require_code_owner_review: true }, true],
    [undefined, false],
  ])("reads a pull request rule with %j as asking for a review: %s", async (parameters, asks) => {
    const { forge, seen } = await stub({
      [rulesOf("release/1%20x")]: says([{ type: "pull_request", parameters }]),
    });
    expect(await forge.reviewRequired("release/1 x")).toBe(asks);
    expect(urls(seen)).toEqual([`${REPO}/rules/branches/release/1%20x?per_page=100&page=1`]);
  });

  it("looks for a review rule on five pages, and only in a pull request rule", async () => {
    const other = { type: "update", parameters: { required_approving_review_count: 2 } };
    const none = await stub({ [rulesOf("main")]: says([...FULL.slice(1), other]) });
    expect(await none.forge.reviewRequired("main")).toBe(false);
    expect(urls(none.seen)).toEqual([1, 2, 3, 4, 5].map(page));
    const asked = { type: "pull_request", parameters: { required_approving_review_count: 1 } };
    const second = await stub({ [rulesOf("main")]: inTurn(says(FULL), says([asked])) });
    expect(await second.forge.reviewRequired("main")).toBe(true);
  });

  it("refuses to guess the merges when GitHub leaves out one button, and fails with a failed read", async () => {
    const buttons = {
      default_branch: "main",
      allow_squash_merge: true,
      allow_merge_commit: true,
      allow_rebase_merge: true,
    };
    for (const missing of Object.keys(buttons)) {
      const { forge } = await stub({
        [`GET ${REPO}`]: says({ ...buttons, [missing]: undefined }),
        [rulesOf("main")]: says([]),
      });
      await expect(forge.mergeWays(), missing).rejects.toMatchObject({ failure: "permission" });
    }
    const { forge } = await stub({
      [`GET ${REPO}`]: says(buttons),
      [rulesOf("main")]: refuses(500, "Server Error"),
    });
    await expect(forge.mergeWays()).rejects.toMatchObject({ failure: "transient" });
  });
});

describe("the team queue's files on a branch with a slash", () => {
  const files = {
    [`GET ${REPO}`]: says({ default_branch: "team/main" }),
    [`GET ${REPO}/contents/.github/workflows`]: says([
      { name: "infinitary-queue.yml", type: "file" },
      { name: "infinitary-batch-checks.yml", type: "dir" },
    ]),
  };
  const LEFT = [".github/workflows/infinitary-queue.yml"];
  const RULES = `GET ${REPO}/rules/branches/team/main`;
  const PROTECTION = `GET ${REPO}/branches/team/main/protection/required_status_checks`;
  const required = (ruleset_id?: number) => ({
    type: "required_status_checks",
    ruleset_id,
    parameters: { required_status_checks: [{ context: BATCH_CHECK }] },
  });

  it.each([
    ["with its name", 9, says({ name: "Main checks" }), 'rule set "Main checks"'],
    ["GitHub gives no name", 9, says({}), "rule set on its default branch"],
    ["that cannot be read", 9, refuses(500, "Server Error"), "rule set on its default branch"],
    ["GitHub names no id for", undefined, says({ name: "None" }), "rule set on its default branch"],
  ] satisfies [string, number | undefined, Route, string][])(
    "names a rule set %s",
    async (_which, id, set, rule) => {
      const { forge, seen } = await stub({
        ...files,
        [RULES]: says([
          { type: "required_status_checks" },
          { ...required(8), type: "workflows" },
          required(id),
        ]),
        [`GET ${REPO}/rulesets/${id}`]: set,
      });
      expect(await forge.teamQueueLeftovers()).toEqual({ files: LEFT, rule });
      expect(urls(seen)).toEqual([
        REPO,
        `${REPO}/contents/.github/workflows?ref=team%2Fmain`,
        `${REPO}/contents/.github/actions/infinitary-batch?ref=team%2Fmain`,
        `${REPO}/contents/.github/infinitary?ref=team%2Fmain`,
        `${REPO}/rules/branches/team/main?per_page=100`,
        ...(id ? [`${REPO}/rulesets/${id}`] : []),
      ]);
    },
  );

  it.each([
    [{ contexts: [BATCH_CHECK] }, "branch protection rule for team/main"],
    [{ checks: [{ context: BATCH_CHECK }] }, "branch protection rule for team/main"],
    [{ contexts: ["build"] }, undefined],
  ])("reads the branch's own protection %j", async (protection, rule) => {
    const { forge } = await stub({
      ...files,
      [RULES]: says(undefined),
      [PROTECTION]: says(protection),
    });
    expect(await forge.teamQueueLeftovers()).toStrictEqual({
      files: LEFT,
      ...(rule ? { rule } : {}),
    });
  });

  it("fails with a read that failed, rather than naming no files or no rule", async () => {
    const folders = await stub({
      ...files,
      [`GET ${REPO}/contents/.github/infinitary`]: refuses(500, "Server Error"),
    });
    await expect(folders.forge.teamQueueLeftovers()).rejects.toMatchObject({
      failure: "transient",
    });
    const rules = await stub({ ...files, [RULES]: refuses(500, "Server Error") });
    await expect(rules.forge.teamQueueLeftovers()).rejects.toMatchObject({ failure: "transient" });
  });
});

describe("the projects a sign-in lists", () => {
  const BARE = { full_name: "octo/meter", clone_url: "https://github.com/octo/meter.git" };
  const FULL = {
    ...BARE,
    html_url: "https://github.com/octo/meter",
    updated_at: "2026-12-01T09:00:00Z",
    private: true,
  };
  const bare = {
    fullName: "octo/meter",
    cloneUrl: "https://github.com/octo/meter.git",
    url: null,
    updatedAt: null,
    private: false,
  };
  const full = {
    ...bare,
    url: "https://github.com/octo/meter",
    updatedAt: "2026-12-01T09:00:00Z",
    private: true,
  };

  it("lists ten full pages, then says there were more", async () => {
    const { forge, seen } = await stub({
      "GET /user/repos": says([FULL, ...Array.from({ length: 99 }, () => BARE)]),
    });
    const { projects, complete } = await forge.listProjectsPaged();
    expect(projects.slice(0, 2)).toStrictEqual([full, bare]);
    expect([projects.length, complete]).toEqual([1000, false]);
    expect(urls(seen)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(
        (page) =>
          `/user/repos?sort=updated&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
      ),
    );
  });

  it.each([
    [BARE, bare],
    [
      { ...FULL, permissions: { push: false } },
      { ...full, canPush: false },
    ],
    [
      { ...FULL, permissions: { push: true } },
      { ...full, canPush: true },
    ],
  ])("finds one by its name: %j", async (json, project) => {
    const { forge } = await stub({ [`GET ${REPO}`]: says(json) });
    expect(await forge.findProject("octo/meter")).toStrictEqual(project);
  });

  it("asks nothing for a name that is not owner/name, and tells an unseen project from a failed read", async () => {
    const { forge, seen } = await stub({ [`GET ${REPO}`]: refuses(500, "Server Error") });
    for (const name of ["octo", "/meter", "octo/meter/docs"])
      expect(await forge.findProject(name), name).toBeNull();
    expect(seen).toEqual([]);
    expect(await forge.findProject("octo/gone")).toBeNull();
    await expect(forge.findProject("octo/meter")).rejects.toMatchObject({ failure: "transient" });
  });
});

describe("a pull request as GitHub answers it", () => {
  const PULL = {
    number: 23,
    html_url: "https://github.com/octo/meter/pull/23",
    title: "fix: correct meter",
    body: "Why",
    head: { sha: HEAD, ref: "inf/meter" },
    base: { ref: "main" },
    // Closed, so its reviews are not read.
    state: "closed",
  };

  it("keeps a draft as one, and a missing description as an empty one", async () => {
    const { forge } = await stub({
      [`GET ${REPO}/pulls`]: says([{ ...PULL, draft: true, body: null }]),
    });
    expect(await forge.changeFor("inf/meter")).toStrictEqual({
      number: 23,
      url: "https://github.com/octo/meter/pull/23",
      branch: "inf/meter",
      headSha: HEAD,
      draft: true,
      title: "fix: correct meter",
      body: "",
      base: "main",
    });
  });

  it.each([
    ["dirty", null, "conflict"],
    ["behind", true, "behind"],
    ["blocked", true, "blocked"],
    ["draft", true, "draft"],
    ["clean", true, "clean"],
    ["clean", false, "conflict"],
    ["clean", null, "computing"],
    ["unstable", true, "clean"],
    ["has_hooks", true, "clean"],
    ["unknown", null, "computing"],
    ["unknown", false, "conflict"],
    ["unknown", true, "computing"],
  ])("reads GitHub's %s with mergeable %s as %s", async (mergeable_state, mergeable, readiness) => {
    const { forge } = await stub({
      [`GET ${REPO}/pulls/23`]: says({ ...PULL, mergeable_state, mergeable }),
    });
    expect((await forge.pull(23)).readiness).toBe(readiness);
  });

  it("is named by its number, or by its branch while it has none", async () => {
    const { forge, seen } = await stub({});
    expect([forge.label(CHANGE), forge.label(UNNUMBERED)]).toEqual(["#23", "inf/meter"]);
    await expect(forge.close(UNNUMBERED)).rejects.toMatchObject({ failure: "unsupported" });
    expect(seen).toEqual([]);
  });

  it.each([
    [400, "refused"],
    [401, "sign-in"],
    [403, "permission"],
    [409, "refused"],
    [413, "refused"],
    [415, "refused"],
    [429, "refused"],
  ])("says a %i wrote nothing: %s", async (status, failure) => {
    const { forge } = await stub({
      [`DELETE ${REPO}/git/refs/heads/inf/meter`]: refuses(status, "Not now"),
    });
    await expect(forge.deleteBranch("inf/meter")).rejects.toMatchObject({
      outcome: "failed",
      failure,
      message: `GitHub answered ${status} when deleting the batch branch. Nothing was written. Not now`,
    });
  });

  it("says a 404 on opening one wrote nothing", async () => {
    const { forge } = await stub({});
    await expect(
      forge.openChange({ branch: "inf/meter", title: "fix", body: "Why", base: "main" }),
    ).rejects.toMatchObject({
      outcome: "failed",
      failure: "refused",
      message: "GitHub answered 404 when opening the pull request. Nothing was written. Not Found",
    });
  });

  it.each([
    [undefined, ""],
    ["Unavailable", ""],
    [{ message: 5, errors: "none" }, ""],
    [{ errors: ["a", { message: 7 }, { message: "One" }, { message: "Two" }, null] }, " One Two"],
  ])("leaves a write GitHub failed on uncertain, with its reasons from %j", async (json, said) => {
    const { forge } = await stub({
      [`DELETE ${REPO}/git/refs/heads/inf/meter`]: says(json, 500),
    });
    await expect(forge.deleteBranch("inf/meter")).rejects.toMatchObject({
      outcome: "uncertain",
      failure: "refused",
      message: `GitHub answered 500 when deleting the batch branch; read it back before any retry.${said}`,
    });
  });
});
