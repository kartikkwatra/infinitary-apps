import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type EvalRun, savedPlanWordsCases, scoreSavedPlanWords } from "./approvalHandoff.ts";

const { values } = parseArgs({ options: { responses: { type: "string" } } });
if (!values.responses) throw new Error("Name the recorded responses");
const responses = JSON.parse(readFileSync(values.responses, "utf8")) as Record<string, EvalRun>;
for (const test of savedPlanWordsCases) {
  const run = responses[test.id];
  const failures = run ? scoreSavedPlanWords(test, run) : ["Missing recorded run"];
  console.log(`${failures.length ? "fail" : "pass"} ${test.id}${failures.map((why) => `; ${why}`).join("")}`);
  if (failures.length) process.exitCode = 1;
}
