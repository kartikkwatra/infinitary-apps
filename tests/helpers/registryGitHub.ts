/**
 * A repository as the registry's scripts see it through GitHub's REST API (docs/public-ci.md, "The
 * registry"): branches of commits of whole trees, pull requests, issues, comments and statuses, held
 * in memory. Every call that writes is kept, so a test can say what was touched.
 */

import { createHash } from "node:crypto";
import { gitHub } from "../../scripts/registry/github.mjs";

const BOT = "github-actions[bot]";
type Files = Record<string, { content: string; mode: string }>;
type Commit = { sha: string; parents: string[]; files: Files };
export type Pull = {
  number: number;
  state: string;
  base: { ref: string };
  head: { sha: string };
  user: { id: number; login: string };
  commits: number;
  merged?: boolean;
};
type Issue = {
  number: number;
  state: string;
  body: string;
  user: { id: number; login: string };
  labels: { name: string }[];
  pull_request?: unknown;
};
type Comment = { id: number; issue: number; user: { login: string }; body: string };

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

export class FakeRegistry {
  commits = new Map<string, Commit>();
  refs: Record<string, string> = {};
  blobs = new Map<string, string>();
  trees = new Map<string, Files>();
  pulls = new Map<number, Pull>();
  issues = new Map<number, Issue>();
  comments: Comment[] = [];
  statuses = new Map<string, { context: string; state: string }[]>();
  repositories = new Map<string, { id: number; private: boolean; owner: { id: number } }>();
  writes: { method: string; path: string; body: unknown }[] = [];
  dispatches: Record<string, string>[] = [];
  private next = 0;
  /** Stands for GraphQL finding nothing at a version that does hold listings. */
  listingsUnanswered = false;

  constructor() {
    this.refs.main = this.commit([], { "README.md": { content: "app\n", mode: "100644" } });
    this.refs.registry = this.commit([], {
      "index.json": { content: '{\n  "version": 1,\n  "listings": []\n}\n', mode: "100644" },
    });
  }

  client() {
    return gitHub({
      repository: "octo-org/apps",
      token: "stand-in",
      fetchImpl: (async (url: string, init: { method: string; body?: string }) => {
        const { pathname, searchParams } = new URL(url);
        const path = pathname.replace("/repos/octo-org/apps", "");
        const body = init.body ? JSON.parse(init.body) : undefined;
        // GraphQL is only ever asked to read.
        if (init.method !== "GET" && path !== "/graphql")
          this.writes.push({ method: init.method, path, body });
        const answer =
          init.method === "GET"
            ? this.read(path, searchParams)
            : this.write(init.method, path, body);
        const status = answer === undefined ? 404 : typeof answer === "number" ? answer : 200;
        return new Response(typeof answer === "number" ? "" : JSON.stringify(answer ?? {}), {
          status,
        });
      }) as unknown as typeof fetch,
    });
  }

  commit(parents: string[], files: Files) {
    const id = sha(`commit ${this.next++} ${parents.join(" ")} ${JSON.stringify(files)}`);
    this.commits.set(id, { sha: id, parents, files });
    this.trees.set(sha(`tree ${id}`), files);
    for (const file of Object.values(files)) this.blobs.set(sha(file.content), file.content);
    return id;
  }

  private at(ref: string) {
    return this.commits.get(this.refs[ref] ?? ref);
  }

  files(ref = "registry") {
    return Object.fromEntries(
      Object.entries(this.at(ref)?.files ?? {}).map(([path, file]) => [path, file.content]),
    );
  }

  private ancestors(id: string): Set<string> {
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length) {
      const next = queue.pop() as string;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(this.commits.get(next)?.parents ?? []));
    }
    return seen;
  }

  /** A pull request of one commit adding `changes` on top of `from`. */
  open(
    number: number,
    user: { id: number; login: string },
    changes: Record<string, string>,
    {
      base = "registry",
      from = base,
      mode = "100644",
      commits = 1,
    }: { base?: string; from?: string; mode?: string; commits?: number } = {},
  ) {
    const parent = this.refs[from] as string;
    const files = { ...this.commits.get(parent)?.files };
    for (const [path, content] of Object.entries(changes)) files[path] = { content, mode };
    const head = this.commit([parent], files);
    this.pulls.set(number, {
      number,
      state: "open",
      base: { ref: base },
      head: { sha: head },
      user,
      commits,
    });
    this.statuses.set(head, [{ context: "Contributor License Agreement", state: "success" }]);
    return this.pulls.get(number) as Pull;
  }

  report(
    number: number,
    user: { id: number; login: string },
    body: string,
    labels = ["listing report"],
  ) {
    this.issues.set(number, {
      number,
      state: "open",
      body,
      user,
      labels: labels.map((name) => ({ name })),
    });
  }

  labels(number: number) {
    return (this.issues.get(number)?.labels ?? []).map((label) => label.name);
  }

  comment(number: number) {
    return this.comments.filter((each) => each.issue === number).at(-1)?.body ?? "";
  }

  private changed(pull: Pull) {
    const head = this.commits.get(pull.head.sha) as Commit;
    const before = this.commits.get(head.parents[0] as string)?.files ?? {};
    const paths = new Set([...Object.keys(before), ...Object.keys(head.files)]);
    return [...paths]
      .filter((path) => before[path]?.content !== head.files[path]?.content)
      .map((filename) => ({
        filename,
        status: !before[filename] ? "added" : !head.files[filename] ? "removed" : "modified",
      }));
  }

  private read(path: string, query: URLSearchParams): unknown {
    for (const [pattern, answer] of this.reads) {
      const found = path.match(pattern);
      if (found) return answer(found[1] as string, query);
    }
    return undefined;
  }

  private readonly reads: [RegExp, (part: string, query: URLSearchParams) => unknown][] = [
    [
      /^\/pulls$/,
      (_, query) =>
        [...this.pulls.values()].filter(
          (p) => p.state === "open" && p.base.ref === query.get("base"),
        ),
    ],
    [/^\/pulls\/(\d+)$/, (number) => this.pulls.get(Number(number))],
    [/^\/pulls\/(\d+)\/files$/, (number) => this.changed(this.pulls.get(Number(number)) as Pull)],
    [
      /^\/git\/commits\/(\w+)$/,
      (id) => {
        const commit = this.commits.get(id);
        return (
          commit && {
            tree: { sha: sha(`tree ${commit.sha}`) },
            parents: commit.parents.map((p) => ({ sha: p })),
          }
        );
      },
    ],
    [
      /^\/git\/trees\/(\w+)$/,
      (id, query) => {
        const files = Object.entries(this.trees.get(id) ?? this.at(id)?.files ?? {});
        // Without `recursive`, GitHub names the top folder's entries alone.
        const top = () =>
          [...new Set(files.map(([path]) => path.split("/")[0]))].map((path) => ({ path }));
        const all = () =>
          files.map(([path, { content, mode }]) => ({
            path,
            mode,
            size: Buffer.byteLength(content),
            sha: sha(content),
          }));
        return { tree: query.get("recursive") ? all() : top() };
      },
    ],
    [
      /^\/compare\/(\w+\.\.\.\w+)$/,
      (range) => {
        const [base, ref] = range.split("...") as [string, string];
        const head = this.refs[ref] as string;
        if (base === head) return { status: "identical" };
        if (this.ancestors(head).has(base)) return { status: "ahead" };
        // GitHub answers 404 for two commits with no history in common.
        const shared = [...this.ancestors(base)].some((id) => this.ancestors(head).has(id));
        return shared ? { status: "diverged" } : undefined;
      },
    ],
    [
      /^\/contents\/(.+)$/,
      (path, query) => {
        const file = this.at(query.get("ref") as string)?.files[path];
        return (
          file && { sha: sha(file.content), content: Buffer.from(file.content).toString("base64") }
        );
      },
    ],
    [/^\/git\/ref\/heads\/registry$/, () => ({ object: { sha: this.refs.registry } })],
    [/^\/commits\/(\w+)\/statuses$/, (id) => this.statuses.get(id) ?? []],
    [
      /^\/issues$/,
      (_, query) =>
        [...this.issues.values()].filter(
          (i) => i.state === "open" && i.labels.some((l) => l.name === query.get("labels")),
        ),
    ],
    [/^\/issues\/comments$/, () => this.comments],
    [
      /^\/issues\/(\d+)\/comments$/,
      (number) => this.comments.filter((c) => c.issue === Number(number)),
    ],
    [/^\/issues\/(\d+)$/, (number) => this.issues.get(Number(number))],
    [
      /^\/repositories\/(\d+)$/,
      (id) => [...this.repositories.values()].find((r) => r.id === Number(id)),
    ],
    [/^\/repos\/(.+)$/, (name) => this.repositories.get(name)],
  ];

  // biome-ignore lint/suspicious/noExplicitAny: the bodies GitHub answers have no one shape
  private write(method: string, path: string, body: any): unknown {
    if (path === "/graphql") {
      const [ref, folder] = body.variables.expression.split(":") as [string, string];
      const entries = Object.entries(this.files(ref))
        .filter(([file]) => file.startsWith(`${folder}/`))
        .map(([file, text]) => ({ name: file.slice(folder.length + 1), object: { text } }));
      const answered = entries.length > 0 && !this.listingsUnanswered;
      return { data: { repository: { object: answered ? { entries } : null } } };
    }
    const [, kind, part] = path.match(/^\/(issues\/comments|issues)\/(\d+)/) ?? [];
    const number = Number(part);
    const route = `${method} ${path.replace(/\/\d+/, "/N")}`;
    if (route === "POST /issues/N/labels") {
      const issue = this.issues.get(number) ?? {
        number,
        state: "open",
        body: "",
        user: { id: 0, login: "" },
        labels: [],
        pull_request: {},
      };
      for (const name of body.labels)
        if (!issue.labels.some((l) => l.name === name)) issue.labels.push({ name });
      this.issues.set(number, issue);
      return issue.labels;
    }
    if (route === "POST /issues/N/comments") {
      const comment = {
        id: this.comments.length + 1,
        issue: number,
        user: { login: BOT },
        body: body.body,
      };
      this.comments.push(comment);
      return { ...comment };
    }
    if (route === "PATCH /issues/comments/N" && kind) {
      (this.comments.find((c) => c.id === number) as Comment).body = body.body;
      return {};
    }
    if (route === "PATCH /issues/N") {
      Object.assign(this.issues.get(number) as Issue, { state: body.state });
      return {};
    }
    if (route === "POST /git/trees") {
      const files = { ...(this.trees.get(body.base_tree) as Files) };
      for (const entry of body.tree)
        files[entry.path] = {
          mode: entry.mode,
          content: entry.content ?? (this.blobs.get(entry.sha) as string),
        };
      const id = sha(`new tree ${this.next++}`);
      this.trees.set(id, files);
      return { sha: id };
    }
    if (route === "POST /git/commits")
      return { sha: this.commit(body.parents, this.trees.get(body.tree) as Files) };
    if (method === "POST" && path.endsWith("/dispatches")) {
      this.dispatches.push(body.inputs);
      return {};
    }
    if (route === "PATCH /git/refs/heads/registry") {
      if (!this.ancestors(body.sha).has(this.refs.registry as string)) return 422;
      this.refs.registry = body.sha;
      // As GitHub does: a pull request whose head the base now reaches reads merged.
      for (const pull of this.pulls.values())
        if (pull.base.ref === "registry" && this.ancestors(body.sha).has(pull.head.sha))
          Object.assign(pull, { state: "closed", merged: true });
      return {};
    }
    return undefined;
  }
}
