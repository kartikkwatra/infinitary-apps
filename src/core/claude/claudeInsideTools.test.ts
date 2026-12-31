import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { insideToolsOf } from "./claudeInsideTools";

/** The app's tools for one session, and a command called as the client calls it. */
async function served(heard: boolean) {
  const tools = insideToolsOf(
    {
      owner: "task-1",
      cwd: "/work/copy",
      builtins: "coding",
      shell: {
        env: {},
        path: [],
        enter: "/enter",
        inside: { start: () => Promise.reject(new Error("no file is read")), give: async () => {} },
      },
    } as unknown as Parameters<typeof insideToolsOf>[0],
    { runBash: async () => ({ kind: "done", exitCode: 0, output: "made" }) },
    () => ({ plugins: [], own: [] }),
  );
  if (!tools) throw new Error("no tools for a session inside");
  const [near, far] = InMemoryTransport.createLinkedPair();
  await tools.server(heard).instance.connect(far);
  const client = new Client({ name: "client", version: "1" });
  await client.connect(near);
  await client.callTool({
    name: "Bash",
    arguments: { command: "make" },
    _meta: { "claudecode/toolUseId": "toolu_1" },
  });
  return tools;
}

// INF-18981's goal has the hook after a call hear what the client's own tool answers. That can
// hold a whole file, so it is kept only until that hook has it.
it("gives a call's answer to the hook after it once, and keeps none where no hook follows", async () => {
  const tools = await served(true);
  expect(tools.answered("toolu_1")).toMatchObject({ stdout: "made", interrupted: false });
  expect(tools.answered("toolu_1")).toBeUndefined();
  expect((await served(false)).answered("toolu_1")).toBeUndefined();
});
