import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeFolder } from "./removeFolder";
import { scratchDir } from "./scratchDirs";

/** Removes every file of the folder it is given, saying so as it starts. */
const TAKES_ITS_FILES_AWAY = `
  const { readdirSync, unlinkSync } = require("node:fs");
  const files = readdirSync(process.argv[1]).map((file) => process.argv[1] + "/" + file);
  process.stdout.write("started");
  for (const file of files) try { unlinkSync(file); } catch {}
`;

// Intent: hosted Linux run 51992895846 failed on a folder still there after its
// file ended, though nothing in its tests was wrong and the removal said nothing.
it("removes a folder whole while a program still takes its own files out of it", async () => {
  const dir = scratchDir("infinitary-taken-away-");
  for (let file = 0; file < 4_000; file++) writeFileSync(join(dir, `file-${file}`), "");
  const program = spawn(process.execPath, ["-e", TAKES_ITS_FILES_AWAY, dir]);
  const ended = once(program, "exit");
  await once(program.stdout, "data");

  removeFolder(dir);

  expect(existsSync(dir)).toBe(false);
  await ended;
});
