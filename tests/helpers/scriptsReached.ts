/** The project's scripts one loads, itself included, by the imports each names: what a job that checks out only some files has to list. */

import { readFileSync } from "node:fs";

export function scriptsReached(entry: string): string[] {
  const reached = new Set<string>();
  const follow = (path: string) => {
    if (reached.has(path)) return;
    reached.add(path);
    const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    for (const [, from] of text.matchAll(/^(?:import .*|\}) from "(\.[^"]+)";$/gm))
      follow(new URL(from as string, `file:///${path}`).pathname.slice(1));
  };
  follow(entry);
  return [...reached].toSorted();
}
