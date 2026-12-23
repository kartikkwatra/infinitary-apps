import { describe, expect, it } from "vitest";
import { startsOnRunBranch } from "./githubRunCopy";

// INA-44, INA-40's approved plan: pushing a temporary tmp/run- branch must start no
// workflow, such as a release. INA-50, INA-49's review: nor may one that follows the test
// workflow's run (`workflow_run`).
// Fixture: `on:` blocks in the forms GitHub's workflow syntax takes.
// Failure: a workflow a run branch can start reads as safe, or a safe one keeps every
// listed run waiting here.

const workflow = (on: string) => `name: Release\n${on}\njobs:\n  build:\n    runs-on: x\n`;

describe("startsOnRunBranch", () => {
  it.each([
    ["a push to any branch", "on: push"],
    ["a push among a list of events", "on: [workflow_dispatch, push]"],
    ["a push with no filter", "on:\n  push:\n  workflow_dispatch:"],
    ["a push filtered by path alone", "on:\n  push:\n    paths: [app/**]"],
    ["a branch pattern", 'on:\n  push:\n    branches: ["**"]'],
    ["a run branch named outright", "on:\n  push:\n    branches:\n      - tmp/run-1"],
    ["branches ignored rather than named", "on:\n  push:\n    branches-ignore: [main]"],
    ["a branch created", "on:\n  create:"],
    ["a branch deleted", "on:\n  delete:"],
    [
      "another workflow finishing",
      "on:\n  workflow_run:\n    workflows: [Listed tests]\n    types: [completed]",
    ],
    ["another workflow finishing, as a word", "on: [workflow_run]"],
    ["a shared filter reused by anchor", 'x: &all\n  branches: ["**"]\non:\n  push: *all'],
    ["no trigger", ""],
    ["a file that is not YAML", "on: [push"],
  ])("says yes to %s", (_name, on) => {
    expect(startsOnRunBranch(workflow(on))).toBe(true);
  });

  it.each([
    [
      "a manual dispatch",
      "on:\n  workflow_dispatch:\n    inputs:\n      test:\n        type: string",
    ],
    ["a push to named branches", "on:\n  push:\n    branches: [main, release]"],
    ["a push of tags alone", 'on:\n  push:\n    tags: ["v*"]'],
    ["a pull request and a schedule", 'on:\n  pull_request:\n  schedule:\n    - cron: "0 3 * * *"'],
    [
      "another workflow finishing on a named branch",
      "on:\n  workflow_run:\n    workflows: [Listed tests]\n    branches: [main]",
    ],
    ["a commented-out push", "on:\n  # push:\n  workflow_dispatch:"],
  ])("says no to %s", (_name, on) => {
    expect(startsOnRunBranch(workflow(on))).toBe(false);
  });
});
