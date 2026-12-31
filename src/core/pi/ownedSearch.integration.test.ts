import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { ProcessRoots } from "../placed/processRoots";
import { asOwner, ownedSearchTool } from "./ownedSearch";

/** A stand-in for Pi's grep or find: it starts its own program, away from any task's folder, and hands back no pid. */
function searchTool(name: string, started: ChildProcess[]): ToolDefinition {
  return {
    name,
    label: name,
    description: name,
    parameters: {},
    execute: async () => {
      await Promise.resolve();
      const child = spawn("sleep", ["5"], { cwd: "/", stdio: "ignore" });
      started.push(child);
      await once(child, "spawn");
      return { content: [{ type: "text", text: "" }], details: undefined };
    },
  } as unknown as ToolDefinition;
}

const run = (tool: ToolDefinition) =>
  tool.execute("call-1", {} as never, undefined, undefined, undefined as never);

describe("a Pi search tool's own program", () => {
  it("is the session owner's while it runs, and no one's once it exits", async () => {
    const roots = new ProcessRoots();
    const started: ChildProcess[] = [];
    await run(ownedSearchTool(searchTool("find", started), "task-7", roots));
    const child = started[0] as ChildProcess;
    expect(child.pid).toBeTypeOf("number");
    expect(roots.read().get(child.pid as number)).toBe("task-7");
    // Not protected: a held search is ended like a shell command.
    expect(roots.protected().has(child.pid as number)).toBe(false);
    child.kill("SIGTERM");
    await once(child, "exit");
    expect(roots.read().has(child.pid as number)).toBe(false);
  });

  it("names its own owner when two sessions search at once", async () => {
    const roots = new ProcessRoots();
    const started: ChildProcess[] = [];
    await Promise.all([
      run(ownedSearchTool(searchTool("grep", started), "task-a", roots)),
      run(ownedSearchTool(searchTool("grep", started), "task-b", roots)),
    ]);
    const owners = new Set(started.map((child) => roots.read().get(child.pid as number)));
    expect(owners).toEqual(new Set(["task-a", "task-b"]));
    for (const child of started) child.kill("SIGTERM");
    await Promise.all(started.map((child) => once(child, "exit")));
    expect(roots.read().size).toBe(0);
  });

  it("leaves a program started outside a search, and any other tool, unowned", async () => {
    const roots = new ProcessRoots();
    asOwner("task-7", () => {}, roots);
    const started: ChildProcess[] = [];
    const other = searchTool("read", started);
    expect(ownedSearchTool(other, "task-7", roots)).toBe(other);
    await run(other);
    expect(roots.read().size).toBe(0);
    for (const child of started) child.kill("SIGTERM");
    await Promise.all(started.map((child) => once(child, "exit")));
  });

  it("registers nothing for a program that never starts", async () => {
    const roots = new ProcessRoots();
    await asOwner(
      "task-7",
      async () => {
        const child = spawn("/nonexistent/search-program", { stdio: "ignore" });
        await once(child, "error").catch(() => {});
      },
      roots,
    );
    expect(roots.read().size).toBe(0);
  });
});
