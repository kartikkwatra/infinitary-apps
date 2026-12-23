import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { CGROUP_ROOT, crewGroups, groupPrograms, sliceOwnerOf } from "../crewGroups";
import { hostEnv } from "../hostEnv";
import { readConnections } from "../tasks/taskGroupPrograms";
import type { ServedBy } from "./runPrograms";

const exec = promisify(execFile);

const CONTAINER = /^0::(.*\/(?:docker|libpod)[-/][0-9a-f]{64}(?:\.scope)?)(?:\/|$)/m;
const LOOPBACK = /^(?:127\.[\d.]+|\[::1\]):(\d+)$/;

/** The container a program is in, by its folder in the cgroup file system. */
async function containerOf(pid: number): Promise<string | undefined> {
  const path = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "");
  const found = CONTAINER.exec(path)?.[1];
  return found && join(CGROUP_ROOT, found);
}

/** Each port `docker ps` lists as published here, with its container's id. */
export function publishedPorts(listed: string): Map<number, string> {
  const ports = new Map<number, string>();
  for (const line of listed.split("\n")) {
    const [id, published = ""] = line.split("\t");
    for (const [, first, last] of published.matchAll(/:(\d+)(?:-(\d+))?->/g))
      for (let port = Number(first); id && port <= Number(last ?? first); port++)
        ports.set(port, id);
  }
  return ports;
}

async function readPublishedPorts(): Promise<Map<number, string>> {
  try {
    const { stdout } = await exec(
      "docker",
      ["ps", "--no-trunc", "--format", "{{.ID}}\t{{.Ports}}"],
      { env: hostEnv(), encoding: "utf8", timeout: RESOURCE_READ_TIMEOUT_MS },
    );
    return publishedPorts(stdout);
  } catch {
    // No Docker here: the port is some other program's.
    return new Map();
  }
}

/** Docker's own two layouts, under systemd and without it. */
const containerFolder = (id: string): string | undefined =>
  [`system.slice/docker-${id}.scope`, `docker/${id}`]
    .map((path) => join(CGROUP_ROOT, path))
    .find((folder) => existsSync(folder));

/**
 * The programs that serve these over a connection, on Linux where crew groups
 * are on: those in a task's group, such as a build daemon an earlier run left
 * warm, and those in a container. The person's own services are neither. A
 * container whose programs run as another user is found by the port it
 * publishes; one that shares the computer's network unseen is not found.
 */
export async function usedServers(clients: ReadonlySet<number>): Promise<ServedBy[] | null> {
  if (crewGroups().kind !== "on") return [];
  const connections = await readConnections();
  if (!connections) return null;
  const found: ServedBy[] = [];
  const inContainer = async (client: number, folder: string) => {
    const container = (await groupPrograms(folder)) ?? [];
    for (const server of container) found.push({ client, server, container });
  };
  const seen = new Set<string>();
  const unseen = new Map<number, number>();
  for (const end of connections) {
    if (end.inbound)
      for (const client of end.peers.filter((pid) => clients.has(pid)))
        for (const server of end.pids) {
          if (client === server) continue;
          if (seen.has(`${client} ${server}`)) continue;
          seen.add(`${client} ${server}`);
          if (await sliceOwnerOf(server)) found.push({ client, server });
          else {
            const folder = await containerOf(server);
            if (folder) await inContainer(client, folder);
          }
        }
    const port = Number(LOOPBACK.exec(end.to ?? "")?.[1]);
    const client = end.pids.find((pid) => clients.has(pid));
    if (port && client !== undefined && end.peers.length === 0 && !end.inbound)
      unseen.set(port, client);
  }
  if (unseen.size > 0) {
    const published = await readPublishedPorts();
    for (const [port, client] of unseen) {
      const id = published.get(port);
      const folder = id && containerFolder(id);
      if (folder) await inContainer(client, folder);
    }
  }
  return found;
}
