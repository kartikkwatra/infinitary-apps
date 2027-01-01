import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type ProcessRoots, processRoots } from "../placed/processRoots";

/** The Pi tools that start a search program of their own (rg, fd). */
export const PI_SEARCH_TOOLS: ReadonlySet<string> = new Set(["grep", "find"]);

const searchOwner = new AsyncLocalStorage<{ owner: string; roots: ProcessRoots }>();
let listening = false;

/**
 * Pi's grep and find start rg and fd themselves and hand over no process
 * number, so the program is caught as Node creates it: Node publishes every
 * new child on its `child_process` channel, synchronously inside `spawn`,
 * where the call's async context still names the session's owner. The pid is
 * only known once the program started, so it is registered on `spawn` and
 * released on `exit`. A program that never started registers nothing.
 */
function listen(): void {
  if (listening) return;
  listening = true;
  subscribe("child_process", (message) => {
    const held = searchOwner.getStore();
    if (!held) return;
    const child = (message as { process?: ChildProcess }).process;
    if (!child) return;
    child.once("spawn", () => {
      if (child.pid === undefined) return;
      const release = held.roots.add(child.pid, held.owner);
      child.once("exit", release);
    });
  });
}

/** Runs `work` so that every program it starts is the owner's, as a crewmate's shell command is. */
export function asOwner<T>(owner: string, work: () => T, roots: ProcessRoots = processRoots): T {
  listen();
  return searchOwner.run({ owner, roots }, work);
}

/** A grep or find whose search program belongs to `owner`; any other tool as it was. */
export function ownedSearchTool(
  tool: ToolDefinition,
  owner: string,
  roots: ProcessRoots = processRoots,
): ToolDefinition {
  if (!PI_SEARCH_TOOLS.has(tool.name)) return tool;
  return {
    ...tool,
    execute: (...given) => asOwner(owner, () => tool.execute(...given), roots),
  } as ToolDefinition;
}

/** Pi's own grep and find, as its builtins are made, with their programs the owner's. */
export function ownedPiSearchTools(
  cwd: string,
  owner: string,
  roots: ProcessRoots = processRoots,
): ToolDefinition[] {
  return [createGrepToolDefinition(cwd), createFindToolDefinition(cwd)].map((tool) =>
    ownedSearchTool(tool as ToolDefinition, owner, roots),
  );
}
