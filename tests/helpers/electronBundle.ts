import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { contractChangeFiles } from "../../src/core/connection/contractChanges";
import { contractRevisionFiles } from "../../src/core/prompts/contractVersion";
import { scratchDir } from "./scratchDirs";

const root = resolve(__dirname, "../..");

/**
 * The Electron binary the app runs on; its package names it, and core
 * imports no electron.
 */
export function electronBinary(): string {
  return join(
    root,
    "node_modules/electron/dist",
    readFileSync(join(root, "node_modules/electron/path.txt"), "utf8"),
  );
}

/**
 * The NODE_PATH a bundled entry runs with. The bundle sits outside the
 * repository, so a package it inlines that requires another at run time, as
 * koffi requires its native `@koromix/koffi-<platform>` package, finds it
 * only through pnpm's folder of every installed package. pnpm's own `vitest`
 * shim sets this; a Vitest started without the shim does not.
 */
export function bundleNodePath(): string {
  return [join(root, "node_modules/.pnpm/node_modules"), process.env.NODE_PATH]
    .filter(Boolean)
    .join(delimiter);
}

/**
 * Builds a test entry into one file, its imports but SQLite inlined, and returns a
 * runner that starts it inside Electron as plain Node (`ELECTRON_RUN_AS_NODE`),
 * where Electron's own file reads show an `.asar` file as a folder.
 */
export async function bundleForElectron(
  entry: string,
): Promise<(...args: string[]) => SpawnSyncReturns<string>> {
  const outDir = scratchDir("infinitary-electron-bundle-");
  const name = `${basename(entry, ".ts")}.mjs`;
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    // Baked in as electron.vite.config.ts does: the bundle has no source
    // folder beside it to list.
    define: {
      __FM_CONTRACT_REVISIONS__: JSON.stringify(contractRevisionFiles()),
      __INF_CONTRACT_CHANGES__: JSON.stringify(contractChangeFiles()),
    },
    resolve: {
      alias: { "@core": resolve(root, "src/core"), "@shared": resolve(root, "src/shared") },
    },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: resolve(root, entry),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      // ws tries these two, which are not installed: Vite would throw for them as the file loads, past ws's own catch.
      commonjsOptions: { ignore: ["bufferutil", "utf-8-validate"] },
      rollupOptions: {
        // It finds its native half beside its own files, so it stays where it is installed.
        external: ["better-sqlite3"],
        output: {
          format: "es",
          entryFileNames: name,
          paths: {
            "better-sqlite3": pathToFileURL(
              createRequire(join(root, "package.json")).resolve("better-sqlite3"),
            ).href,
          },
        },
      },
    },
  });
  return (...args) =>
    spawnSync(electronBinary(), [join(outDir, name), ...args], {
      encoding: "utf8",
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: bundleNodePath() },
    });
}
