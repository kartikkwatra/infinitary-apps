import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { readComparisonTrialFiles } from "./claudeCodeCompareRecords.ts";
import { type ComparisonTrial, scoreComparison } from "./claudeCodeCompareScore.ts";

const { values } = parseArgs({
  options: {
    trials: { type: "string", multiple: true },
    run: { type: "string", multiple: true },
    threshold: { type: "string", default: "1.25" },
  },
});
if (Boolean(values.trials?.length) === Boolean(values.run?.length))
  throw new Error("Use --run DIR for each comparison shard, or --trials FILE for offline scoring");
const shards = values.run?.map(readComparisonTrialFiles) ?? [];
const first = shards[0];
if (first && shards.some((shard) => shard.version !== first.version || shard.clientVersion !== first.clientVersion ||
  shard.design !== first.design || shard.account !== first.account)) throw new Error("Comparison shards must share the same design, version, client and account");
const pairs = shards.map(({ trials }) => {
  const abandoned = new Set(trials.filter(({ notStarted }) => notStarted).map(({ task, repeat }) => `${task}/${repeat}`));
  return trials.map((trial) => ({ trial, abandoned: abandoned.has(`${trial.task}/${trial.repeat}`) }));
}).flat();
const interrupted = pairs.flatMap(({ trial, abandoned }) => abandoned ? [trial] : []);
const trials = values.run ? pairs.flatMap(({ trial, abandoned }) => abandoned ? [] : [trial]) : (values.trials ?? []).flatMap((file) => {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("Each trials file must be an array");
  return parsed as ComparisonTrial[];
});
const score = trials.length ? scoreComparison(trials, Number(values.threshold)) : { verdict: "inconclusive", reasons: ["No completed pairs"] };
const incomplete = first && trials.length !== first.expectedPairs * 2;
console.log(JSON.stringify({ ...score, ...(incomplete ? { verdict: "inconclusive", scheduledPairs: first.expectedPairs } : {}),
  ...(first ? { interrupted, countedInput: shards.reduce((sum, shard) => sum + shard.countedInput, 0) } : {}),
}, null, 2));
