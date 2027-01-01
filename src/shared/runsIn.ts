import { z } from "zod";

/**
 * Where a project's crewmates run their commands (docs/worker-environments.md):
 * `null` is a working copy on the computer, the default, and each other name is
 * what holds an environment for each task: a local program with a container, or
 * with a Linux or macOS virtual machine, or a cloud sandbox at whichever
 * connected provider takes the task (`cloudSandboxes.ts`).
 */
export const containerRuntimeSchema = z.enum([
  "docker",
  "podman",
  "container",
  "tart-linux",
  "tart-macos",
]);
export type ContainerRuntime = z.infer<typeof containerRuntimeSchema>;

/** A machine that costs money. Only the first mate's computer, which keeps the providers' keys, reaches one. */
export const CLOUD = "cloud";

/** A task's cloud sandbox where a move names the place it leaves, in the English agents and the wire read. */
// i18n-exempt: the English a saved line keeps; a window draws its own word (`movePlace`)
export const ITS_SANDBOX = "its cloud sandbox";

export const environmentKindSchema = z.enum([...containerRuntimeSchema.options, CLOUD]);
export type EnvironmentKind = z.infer<typeof environmentKindSchema>;

export const runsInSchema = environmentKindSchema.nullable();
export type RunsIn = z.infer<typeof runsInSchema>;

export const CONTAINER_RUNTIMES = containerRuntimeSchema.options;

/** Whether it holds a task in a virtual machine, and not in a container. */
export const isGuest = (runtime: ContainerRuntime) =>
  runtime === "tart-linux" || runtime === "tart-macos";

/** The program a person installs for each. */
// i18n-exempt: product names, the same in every language
export const RUNTIME_APPS: Readonly<Record<ContainerRuntime, string>> = {
  docker: "Docker",
  podman: "Podman",
  container: "Apple container",
  "tart-linux": "Tart",
  "tart-macos": "Tart",
};

/** Each choice's own name. */
// i18n-exempt: product names, the same in every language
export const RUNTIME_NAMES: Readonly<Record<ContainerRuntime, string>> = {
  docker: "Docker",
  podman: "Podman",
  container: "Apple container",
  "tart-linux": "Tart (Linux)",
  "tart-macos": "Tart (macOS)",
};

/**
 * A saved value as read back. One this build does not know throws: read as a
 * working copy, it would run on the computer what its project keeps off it.
 * A row keeps the value as saved and this is asked where a command would run,
 * so one such task stops itself alone and never the whole list.
 */
export function savedRunsIn(value: unknown): RunsIn {
  return runsInSchema.parse(value ?? null);
}

/** What a computer says of one runtime it could hold a task in. */
export const runtimeFactSchema = z.object({
  runtime: containerRuntimeSchema,
  /** `stopped`: installed, and its engine or service does not answer. `unsupported`: a computer it cannot run on. */
  state: z.enum(["ready", "stopped", "missing", "unsupported"]),
});
export type RuntimeFact = z.infer<typeof runtimeFactSchema>;

/** Asks for the virtual machine apps too, which a side from before them could not read (`tart-guests.md`). */
export const guestsTooSchema = z.object({ guests: z.literal(true) });

/** The order that asks a computer that runs work how its container apps are now (`container-app-states.md`). */
export const CONTAINER_APPS_ORDER = "inf:computer:container-apps";
export const containerAppOrders = {
  [CONTAINER_APPS_ORDER]: {
    effect: "read",
    request: z.tuple([guestsTooSchema.optional()]),
    response: z.array(runtimeFactSchema),
  },
} as const;

const TOOL_PREFIX = "container-runtime.";

/**
 * The required program that stands for a runtime ready to hold a task,
 * when a home compares computers (`PlacementFacts.tools`). A computer from
 * before that runtime finds no program of this name, so it answers that it has
 * none, which is right of it.
 */
export function runtimeTool(runtime: ContainerRuntime): string {
  return `${TOOL_PREFIX}${runtime}`;
}

export function runtimeOfTool(tool: string): ContainerRuntime | undefined {
  if (!tool.startsWith(TOOL_PREFIX)) return undefined;
  return containerRuntimeSchema.safeParse(tool.slice(TOOL_PREFIX.length)).data;
}

/** A required program as a person reads it. */
export function toolName(tool: string): string {
  const runtime = runtimeOfTool(tool);
  return runtime ? RUNTIME_NAMES[runtime] : tool;
}
