import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { routeGitHubThroughEndpoint } from "../../../tests/helpers/signedInGitRoute";
import { git } from "./git";

// This file is not about the utility-QoS clamp, so what the product spawns
// runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const ADDRESS = "https://github.com/bakery/site.git";

// Outside issue 3643: a reader that asked git for a remote's address got the
// app's own endpoint, so it took the project for one that lives at 127.0.0.1.
it.each([
  [["remote", "get-url", "origin"], ADDRESS],
  [["remote", "get-url", "--push", "--all", "origin"], ADDRESS],
  [["remote", "-v"], `origin\t${ADDRESS} (fetch)\norigin\t${ADDRESS} (push)`],
  [["ls-remote", "--get-url", "--", ADDRESS], ADDRESS],
])(
  "git %j prints the code host's address, never the app's endpoint for it",
  async (args, printed) => {
    routeGitHubThroughEndpoint();
    const project = scratchDir("infinitary-address-reads-");
    await git(project, ["init", "-q"]);
    await git(project, ["remote", "add", "origin", ADDRESS]);

    expect(await git(project, args)).toBe(printed);
  },
);
