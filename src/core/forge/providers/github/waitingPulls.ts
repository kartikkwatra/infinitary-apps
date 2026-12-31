import type { ForgeChange, ForgeChecks, ForgePull, KeptAnswers } from "../../forge";

/**
 * The quiet refresh's question about the pull requests that wait
 * (docs/forge.md, "Asking which waiting pull requests changed"). One GraphQL
 * request says of many open pull requests how their state, version, comments,
 * merge state and checks stand: a pull request's mark. While its mark stays as
 * it was, the reads of a pass are answered from what the last whole reads
 * said, so everything a pass does with them stays the same.
 */

/** Pull requests one request asks about: 30 took 4.7 seconds of GitHub's 10, and 50 took 8.2. */
export const WAITING_PULLS_A_REQUEST = 30;
/** Requests out at once, since GitHub also limits how long a minute's queries may take together. */
const REQUESTS_AT_ONCE = 3;
/** Check suites read for one pull request; one with more is read whole. */
const SUITES = 50;
/** Suites one request asks for their checks, and the checks read of each; one with more is read whole. */
const SUITES_A_REQUEST = 50;
const CHECKS = 50;
/** The app whose suites' last update moves with every check in them. */
const ACTIONS = "github-actions";
/** How long kept answers stand in for a whole read, whatever the marks say. */
export const WHOLE_READ_EVERY_MS = 6 * 60 * 60_000;
/** The pull requests whose answers are kept, the least recently asked for going first. */
const KEPT_PULLS = 1_000;

type SuiteNode = {
  id?: string;
  app?: { slug?: string } | null;
  status?: string;
  conclusion?: string | null;
  updatedAt?: string;
};
type Listed<T> = { totalCount?: number; nodes?: (T | null)[] | null } | null;
type PullNode = {
  number?: number;
  state?: string;
  isDraft?: boolean;
  updatedAt?: string;
  headRefOid?: string;
  baseRefName?: string;
  reviewDecision?: string | null;
  mergeStateStatus?: string;
  commits?: Listed<{
    commit?: {
      oid?: string;
      status?: { contexts?: { context: string; state: string; createdAt?: string }[] } | null;
      checkSuites?: Listed<SuiteNode>;
    } | null;
  }>;
} | null;

type Kept = {
  mark: string;
  merge: string | undefined;
  /** When the whole reads the answers came from began; undefined until a second look at the mark. */
  readAt: number | undefined;
  answers: Map<string, unknown>;
};

/** The marks and answers of every GitHub project, held once for the app as `GitHubWatchFacts` is. */
export class GitHubWaitingAnswers {
  private readonly kept = new Map<string, Kept>();

  /**
   * The pass a mark allows. The first look at a mark reads whole and keeps
   * nothing: GitHub works out whether a pull request may merge a moment after
   * its checks end, which that read can be too early for. The second look
   * reads whole and keeps the answers, and a later one is answered from them.
   */
  pass(key: string, mark: string, merge: string | undefined): KeptAnswers {
    const before = this.kept.get(key);
    // GitHub says no merge state while it works one out, which is no news.
    const same = before?.mark === mark && (merge === undefined || merge === before.merge);
    const kept: Kept = same
      ? before
      : { mark, merge, readAt: undefined, answers: new Map<string, unknown>() };
    this.kept.delete(key);
    this.kept.set(key, kept);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= KEPT_PULLS) break;
      this.kept.delete(oldest);
    }
    if (!same) return { of: key, answer: (_call, read) => read() };
    const due = kept.readAt === undefined || Date.now() - kept.readAt >= WHOLE_READ_EVERY_MS;
    if (due) {
      kept.readAt = Date.now();
      kept.answers = new Map();
    }
    // A pass let go at its limit writes to its own answers, never to a later pass's.
    const { answers } = kept;
    return {
      of: key,
      answer: async (call, read, keeps) => {
        if (!due && answers.has(call)) return structuredClone(answers.get(call)) as never;
        const value = await read();
        if (keeps(value)) answers.set(call, structuredClone(value));
        else answers.delete(call);
        return value;
      },
    };
  }
}

type WaitingReads = {
  owner: string;
  name: string;
  answers: GitHubWaitingAnswers;
  /** What a pull request's answers are kept under: its project, its number and the sign-in. */
  keyOf: (number: number) => string;
  graphql: (query: string) => Promise<unknown>;
  /** What a base branch asks of a pull request's checks, which no field of the pull request says. */
  asksOf: (base: string) => Promise<unknown>;
};

export class GitHubWaitingPulls {
  constructor(private readonly options: WaitingReads) {}

  async ask(numbers: readonly number[]): Promise<Map<number, KeptAnswers>> {
    const passes = new Map<number, KeptAnswers>();
    const asks = new Map<string, Promise<string>>();
    const asksOf = (base: string) => {
      const asked = asks.get(base) ?? this.options.asksOf(base).then((is) => JSON.stringify(is));
      asks.set(base, asked);
      return asked;
    };
    const requests: number[][] = [];
    for (let from = 0; from < numbers.length; from += WAITING_PULLS_A_REQUEST)
      requests.push(numbers.slice(from, from + WAITING_PULLS_A_REQUEST));
    const next = async (): Promise<void> => {
      for (let some = requests.shift(); some; some = requests.shift())
        await this.request(some, asksOf, passes).catch((caught: unknown) => {
          // Not even a rate limit holds these: GraphQL's hour is not the one the whole reads spend.
          console.warn("[forge] the waiting pull requests were not answered together:", caught);
        });
    };
    await Promise.all(Array.from({ length: REQUESTS_AT_ONCE }, next));
    return passes;
  }

  private async request(
    numbers: readonly number[],
    asksOf: (base: string) => Promise<string>,
    passes: Map<number, KeptAnswers>,
  ): Promise<void> {
    const { owner, name, answers, keyOf } = this.options;
    const asked = numbers.map(
      (number, at) =>
        // i18n-exempt: a GraphQL query sent to GitHub, never shown
        `i${at}: pullRequest(number: ${number}) { number state isDraft updatedAt headRefOid baseRefName reviewDecision mergeStateStatus commits(last: 1) { nodes { commit { oid status { contexts { context state createdAt } } checkSuites(first: ${SUITES}) { totalCount nodes { id app { slug } status conclusion updatedAt } } } } } }`,
    );
    const answer = (await this.options.graphql(
      // i18n-exempt: a GraphQL query sent to GitHub, never shown
      `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${asked.join(" ")} } }`,
    )) as { repository?: Record<string, PullNode> | null } | null;
    const nodes = numbers.map((_, at) => answer?.repository?.[`i${at}`] ?? null);
    const checks = await this.checksOf(nodes.flatMap(othersSuites));
    await Promise.all(
      numbers.map(async (number, at) => {
        const node = nodes[at] ?? null;
        const mark = markOf(number, node, checks);
        if (!mark || !node?.baseRefName) return;
        const merge = node.mergeStateStatus === "UNKNOWN" ? undefined : node.mergeStateStatus;
        const whole = `${mark} ${await asksOf(node.baseRefName)}`;
        passes.set(number, answers.pass(keyOf(number), whole, merge));
      }),
    );
  }

  /**
   * The checks in suites of apps other than GitHub Actions, by suite. Such an
   * app can finish or add a check without the suite's last update moving:
   * Vercel's did two days after it. A suite cut short has no entry.
   */
  private async checksOf(suites: readonly string[]): Promise<Map<string, unknown[]>> {
    const checks = new Map<string, unknown[]>();
    for (let from = 0; from < suites.length; from += SUITES_A_REQUEST) {
      const ids = JSON.stringify(suites.slice(from, from + SUITES_A_REQUEST));
      const answer = (await this.options.graphql(
        // i18n-exempt: a GraphQL query sent to GitHub, never shown
        `query { nodes(ids: ${ids}) { ... on CheckSuite { id checkRuns(first: ${CHECKS}) { totalCount nodes { databaseId name status conclusion startedAt completedAt detailsUrl } } } } }`,
      )) as { nodes?: ({ id?: string; checkRuns?: Listed<unknown> } | null)[] } | null;
      for (const suite of answer?.nodes ?? []) {
        const runs = suite?.checkRuns;
        if (suite?.id && runs?.nodes && runs.totalCount === runs.nodes.length)
          checks.set(suite.id, runs.nodes);
      }
    }
    return checks;
  }
}

const suitesOf = (node: PullNode) => node?.commits?.nodes?.[0]?.commit?.checkSuites?.nodes ?? [];

const othersSuites = (node: PullNode): string[] =>
  suitesOf(node).flatMap((suite) => (suite?.id && suite.app?.slug !== ACTIONS ? [suite.id] : []));

/**
 * Everything GitHub said of an open pull request but its merge state, or
 * nothing when it is closed, a draft, cut short or not answered whole: those
 * are read whole on every pass.
 */
function markOf(
  number: number,
  node: PullNode,
  checks: ReadonlyMap<string, unknown[]>,
): string | undefined {
  const commit = node?.commits?.nodes?.[0]?.commit;
  const suites = commit?.checkSuites;
  if (
    node?.number !== number ||
    node.state !== "OPEN" ||
    node.isDraft !== false ||
    !node.updatedAt ||
    !node.headRefOid ||
    commit?.oid !== node.headRefOid ||
    !suites?.nodes ||
    suites.totalCount !== suites.nodes.length ||
    suites.nodes.some((suite) => !suite?.id) ||
    othersSuites(node).some((id) => !checks.has(id))
  )
    return undefined;
  const sorted = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
  return JSON.stringify([
    node.headRefOid,
    node.baseRefName,
    node.updatedAt,
    node.reviewDecision ?? null,
    sorted(suites.nodes),
    sorted(othersSuites(node).map((id) => [id, sorted(checks.get(id) ?? [])])),
    sorted(commit.status?.contexts ?? []),
  ]);
}

/** Whether a pull request's reading can stand in for a later one: a state GitHub is done working out. */
export const keepsPull = (pull: ForgePull): boolean =>
  pull.state === "open" &&
  !pull.merged &&
  pull.readiness !== "computing" &&
  pull.readiness !== "draft" &&
  pull.review?.state !== "unknown";

export const keepsChange = (change: ForgeChange | null): boolean =>
  change !== null && change.draft !== true;

/**
 * Whether a reading of checks can stand in for a later one: every check read
 * and none still to finish. What is pending also moves with the time alone, as
 * a wait for a run GitHub has not created yet does.
 */
export const keepsChecks = (checks: ForgeChecks): boolean =>
  checks.complete === true &&
  !checks.problem &&
  checks.items.length > 0 &&
  checks.items.every((item) => item.state !== "pending");
