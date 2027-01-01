import { expect, it } from "vitest";
import { type CloudRow, projectClouds, projectsToAllow } from "./cloudConnections";

/**
 * What a project's Runs on says of its accounts. INF-23026's approved design:
 * code "goes only to a connected provider that is not paused and serves it by
 * Use on. A yes the captain clicked must also name that provider", and "a new
 * task takes the first provider in the captain's order with a working key".
 */

const row = (
  id: string,
  set: { allowed?: boolean; refused?: boolean; paused?: true; useOn?: string[] } = {},
): CloudRow => {
  const { allowed, refused, ...rest } = set;
  return {
    id,
    name: id,
    kind: "cloud-sandboxes",
    health: refused ? "needs_reauth" : "ok",
    ...rest,
    cloud: { allowed: allowed ? ["website"] : [] },
  } as unknown as CloudRow;
};
const read = (...rows: CloudRow[]) => {
  const { open, asks } = projectClouds(rows, "shop", "website");
  return { open: open.map(({ id }) => id), asks: asks.map(({ id }) => id) };
};

it.each([
  ["none is allowed yet", [row("e2b"), row("boat")], [], ["e2b", "boat"]],
  ["one is allowed and starts", [row("e2b", { allowed: true }), row("boat")], ["e2b"], []],
  // Found in review: it said that every provider was paused, and asked nothing.
  [
    "the allowed one is paused and another only lacks the yes",
    [row("e2b", { allowed: true, paused: true }), row("boat")],
    [],
    ["boat"],
  ],
  // Found in review: the question also named one that could not take the tasks.
  [
    "the allowed one is paused and only one of the others starts",
    [
      row("e2b", { allowed: true, paused: true }),
      row("boat"),
      row("agent37", { paused: true }),
      row("spare", { refused: true }),
    ],
    [],
    ["boat"],
  ],
  // Found in review: it named the account with the refused key as where tasks go.
  [
    "an allowed one's key was refused",
    [row("e2b", { allowed: true, refused: true }), row("boat", { allowed: true })],
    ["boat"],
    [],
  ],
  [
    "the only allowed one's key was refused and another lacks the yes",
    [row("e2b", { allowed: true, refused: true }), row("boat")],
    [],
    ["boat"],
  ],
  [
    "no yes would help, since the other is paused too",
    [row("e2b", { allowed: true, paused: true }), row("boat", { paused: true })],
    [],
    [],
  ],
  [
    "one serves another project alone",
    [row("e2b", { allowed: true, useOn: ["blog"] }), row("boat", { useOn: ["shop"] })],
    [],
    ["boat"],
  ],
] satisfies [string, CloudRow[], string[], string[]][])(
  "reads where a project's tasks go when %s",
  (_, rows, open, asks) => {
    expect(read(...rows)).toEqual({ open, asks });
  },
);

it("asks at an account only for the projects Runs on sends to a cloud sandbox", () => {
  const project = (id: string, runsOn: string | null, archived = false) => ({
    id,
    name: id,
    archived,
    repos: [{ id: `${id}-repo`, runsOn }],
  });
  const projects = [
    project("shop", "cloud"),
    project("blog", null),
    project("docs", "device-mini"),
    project("old", "cloud", true),
  ];
  expect(projectsToAllow(row("boat"), projects)).toEqual([
    { name: "shop", repoIds: ["shop-repo"] },
  ]);
  expect(projectsToAllow(row("boat", { useOn: ["blog"] }), projects)).toEqual([]);
});
