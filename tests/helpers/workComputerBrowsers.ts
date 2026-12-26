import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import { afterEach } from "vitest";
import { ComputerBrowsers } from "../../src/core/helper/browsers";
import { PlacedBrowsers } from "../../src/core/placed/placedBrowsers";
import { scratchDir } from "./scratchDirs";
import { FakePage, flush } from "./taskBrowserStandIn";

const opened: ComputerBrowsers[] = [];

afterEach(() => {
  for (const browsers of opened.splice(0)) browsers.closeAll();
});

/**
 * The home's view of a computer whose task browser it reaches
 * (docs/task-browser.md, "On another computer"), wired to that computer's own
 * browsers: a real `PlacedBrowsers` over a real `ComputerBrowsers`, whose
 * pages are the stand-in host's. Task `t1`'s crewmate there has opened `url`.
 */
export async function workComputerBrowsers({ url, changes }: { url: string; changes: string[] }) {
  const dir = scratchDir("infinitary-work-browsers-");
  const pages: FakePage[] = [];
  let computer: ComputerBrowsers | undefined;
  const home = new PlacedBrowsers({
    devices: {
      ask: async (_device, channel, args) => computer?.answer(channel, args),
      onWorkDevice: () => () => {},
      version: () => ({ contract: PROTOCOL_VERSION, takesWork: true, changes }),
    },
    deviceOf: () => "work",
    nameOf: () => "Work computer",
    note: () => {},
    onChange: () => {},
    onReturned: () => {},
    log: () => {},
  });
  computer = await ComputerBrowsers.open({
    host: {
      open: async (input) => {
        const page = new FakePage(input);
        pages.push(page);
        return page;
      },
    },
    spawner: {
      spawn: () => {
        throw new Error("No command runs on this computer here.");
      },
    },
    binDir: join(dir, "bin"),
    version: "9.9.9-test",
    keysDir: join(dir, "task-channel"),
    evidenceDir: (task) => join(dir, task, "evidence"),
    taskFolder: (task) => join(dir, task),
    heldTasks: () => ["t1"],
    tell: async (channel, args) => {
      if (channel !== "inf:work:browser") return;
      const [{ task, fact }] = args as [{ task: string; fact: TaskBrowserFact | null }];
      home.heardFact("work", task, fact);
    },
    ask: async () => undefined,
    homeChanges: () => changes,
    log: () => {},
  });
  opened.push(computer);
  await computer.browsers.forTask("t1").navigate({ url });
  await flush();
  const fact = home.fact("t1");
  if (fact?.state !== "open" || fact.session === undefined || fact.generation === undefined) {
    throw new Error("the page did not open on that computer");
  }
  const handle = { session: fact.session, generation: fact.generation };
  return { home, computer, page: pages[0] as FakePage, handle };
}
