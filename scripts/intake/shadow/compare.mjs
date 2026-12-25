/**
 * Compares GitHub's intake shadow with the local rounds (docs/outside-intake.md, "On GitHub, in
 * shadow"): for each item the shadow decided, whether the local round's reply to the same outside
 * act went out with the same disposition; how many tokens each item cost; and how many items ran
 * before a plan limit stopped runs.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readMark } from "../../triage-mark.mjs";
import { readMethodTemplates } from "../draft-check.mjs";

/** Every JSON file under `dir` whose name starts with `prefix`, parsed. */
function filesUnder(dir, prefix) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...filesUnder(path, prefix));
    else if (name.startsWith(prefix) && name.endsWith(".json")) found.push(JSON.parse(readFileSync(path, "utf8")));
  }
  return found;
}

/**
 * The local round's replies: comments that open with the crewmate line from an account that can
 * write, each with its item, time and disposition (`none` for an unmarked first reply).
 */
export function localReplies(comments, permissions, crewmateLine = readMethodTemplates().crewmateLine) {
  const replies = [];
  for (const comment of comments) {
    const login = comment.user?.login ?? comment.login ?? "";
    if (!["admin", "write"].includes(permissions[login])) continue;
    const body = String(comment.body ?? "").replace(/\r\n/g, "\n").trim();
    if (body.split("\n", 1)[0].trim() !== crewmateLine) continue;
    const number = Number(String(comment.issue_url ?? comment.number ?? "").match(/(\d+)$/)?.[1]);
    if (!Number.isInteger(number)) continue;
    replies.push({ number, createdAt: comment.created_at ?? comment.createdAt, disposition: readMark(body) ?? "none" });
  }
  return replies.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/**
 * One item's comparison: the shadow's decision beside the local reply to the same act. Only an
 * act the local round answered is comparable ("A compare script reports, for items the local round
 * answered, how often the two agree"); a held item the local round answered too is `local-only`.
 */
export function compareItem(decision, replies) {
  const local = replies.find((reply) => reply.number === decision.number && decision.actAt && Date.parse(reply.createdAt) > Date.parse(decision.actAt));
  const shadowDisposition = decision.noMark ? "none" : (decision.disposition ?? null);
  const row = { number: decision.number, actAt: decision.actAt ?? null };
  if (decision.decision === "skip" || decision.decision === "unread" || decision.decision === "refused") {
    return { ...row, outcome: "not-comparable", shadow: decision.decision, local: local?.disposition ?? null };
  }
  const shadow = decision.decision === "would-send" ? shadowDisposition : "hold";
  if (!local) return { ...row, outcome: "not-comparable", shadow, local: null };
  if (decision.decision !== "would-send") return { ...row, outcome: "local-only", shadow, local: local.disposition };
  return { ...row, outcome: local.disposition === shadowDisposition ? "agree" : "differ", shadow, local: local.disposition };
}

/**
 * One decision for each item and outside act: a later run that read the same act again adds no
 * row. A decided read wins over an unread, skipped or refused one of the same act.
 */
export function oneDecisionPerAct(decisions) {
  const undecided = new Set(["unread", "skip", "refused"]);
  const kept = new Map();
  for (const decision of decisions) {
    const key = `${decision.number}@${decision.actAt ?? ""}`;
    const before = kept.get(key);
    if (!before || (undecided.has(before.decision) && !undecided.has(decision.decision))) kept.set(key, decision);
  }
  return [...kept.values()];
}

/**
 * Input, output and cached tokens per item read over every usage record, and the plan limit's
 * reach. An item read again in a later run is a second read that spent allowance, so the divisor
 * is item reads (each reader run's batch), and `items` counts distinct items beside it.
 */
export function usageReport(usages) {
  const items = new Set();
  let reads = 0;
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const usage of usages) {
    for (const n of usage.batch ?? []) items.add(n);
    if (usage.role === "reader") reads += (usage.batch ?? []).length;
    for (const key of Object.keys(total)) total[key] += usage.tokens?.[key] ?? 0;
  }
  const perItem = Object.fromEntries(Object.entries(total).map(([key, value]) => [key, reads ? Math.round(value / reads) : 0]));
  const limited = usages.filter((u) => u.limited).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0] ?? null;
  // An item ran when its checker, the last agent of its batch, finished after starting before the
  // first stop; a checker started later shows the plan's window opened again, not how far it went.
  const ran = new Set();
  for (const usage of usages) {
    if (usage.role !== "checker" || usage.error || usage.refused) continue;
    if (limited && Date.parse(usage.startedAt) > Date.parse(limited.startedAt)) continue;
    for (const n of usage.batch ?? []) ran.add(n);
  }
  return { items: items.size, reads, total, perItem, limitedAt: limited?.startedAt ?? null, ranBeforeLimit: ran.size };
}

/** The whole report: agreement over the acts the local round answered, per-act rows and usage. */
export function compareShadow({ gates, usages, replies }) {
  const rows = oneDecisionPerAct(gates.flatMap((gate) => gate.decisions)).map((decision) => compareItem(decision, replies));
  const count = (outcome) => rows.filter((row) => row.outcome === outcome).length;
  const comparable = rows.length - count("not-comparable");
  const agreed = count("agree");
  return {
    rows,
    counts: Object.fromEntries(["agree", "differ", "local-only", "not-comparable"].map((o) => [o, count(o)])),
    agreement: comparable ? agreed / comparable : null,
    usage: usageReport(usages),
  };
}

function main() {
  const { values } = parseArgs({ options: { shadow: { type: "string" }, comments: { type: "string" }, permissions: { type: "string" }, json: { type: "boolean", default: false } } });
  if (!values.shadow || !values.comments || !values.permissions) {
    console.error("Usage: compare.mjs --shadow DIR --comments FILE --permissions FILE [--json]");
    process.exit(2);
  }
  const replies = localReplies(JSON.parse(readFileSync(values.comments, "utf8")), JSON.parse(readFileSync(values.permissions, "utf8")));
  const report = compareShadow({ gates: filesUnder(values.shadow, "gate-"), usages: filesUnder(values.shadow, "usage-"), replies });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const c = report.counts;
  const share = report.agreement === null ? "none comparable" : `${Math.round(report.agreement * 100)}%`;
  console.log(`Agreement with the local rounds, over the acts they answered: ${share} (${c.agree} same reply, ${c.differ} different disposition, ${c["local-only"]} held by the shadow but answered locally, ${c["not-comparable"]} not comparable).`);
  const u = report.usage;
  console.log(`Tokens per item read over ${u.reads} reads of ${u.items} items: ${u.perItem.input} input, ${u.perItem.cacheRead} cached read, ${u.perItem.cacheWrite} cache write, ${u.perItem.output} output.`);
  console.log(u.limitedAt ? `A plan limit stopped runs at ${u.limitedAt}; ${u.ranBeforeLimit} items ran before it.` : `No plan limit stopped a run; ${u.ranBeforeLimit} items ran.`);
  for (const row of report.rows) console.log(`#${row.number}: ${row.outcome} (shadow ${row.shadow ?? "-"}, local ${row.local ?? "-"})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
