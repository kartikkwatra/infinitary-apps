import { copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type BuildOptions, build, type Plugin } from "vite";
import { inlineCatalogPlugin } from "./generate-messages";

/**
 * The browser door's page entry (docs/browser-door.md): `src/web/bridge.ts`
 * built on its own into `out/web/bridge.js`, whose packed copy
 * (`scripts/browser-copy.ts`) the page runs before the window's own scripts.
 *
 * It is a build of its own because the bridge reads the whole contract
 * (`src/shared/ipc.ts`) to answer as the preload does, and the window's page
 * bundle fence keeps that module out of `out/renderer`. Its few words carry
 * every language inline, since the bridge speaks before the window loads its
 * catalog.
 */
export async function buildWebBridge(root: string, outDir: string): Promise<void> {
  await buildPage(root, outDir);
  await buildAlone(root, outDir, "notifications", "src/web/notificationsWorker.ts");
  // It runs before the first paint, so it is a plain script and speaks every language itself.
  await buildAlone(root, outDir, "opening", "src/web/opening.ts", [inlineCatalogPlugin(root)]);
  await copyHomeScreen(root, outDir);
}

/**
 * One script with nothing beside it, as the page's worker and its opening
 * screen are: the door serves the worker at its root, where a chunk's
 * relative address would name no file.
 */
async function buildAlone(
  root: string,
  outDir: string,
  name: string,
  entry: string,
  plugins: Plugin[] = [],
): Promise<void> {
  await build({
    configFile: false,
    root,
    mode: "production",
    logLevel: "warn",
    publicDir: false,
    plugins,
    resolve: { alias: { "@shared": resolve(root, "src/shared") } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      outDir,
      emptyOutDir: false,
      minify: true,
      sourcemap: false,
      reportCompressedSize: false,
      target: TARGET,
      rollupOptions: {
        onwarn: refuseMissing,
        input: { [name]: resolve(root, entry) },
        output: { format: "iife", entryFileNames: "[name].js" },
      },
    },
  });
}

/** What a Home Screen shows of the page: its manifest and its icons, beside the bridge. */
async function copyHomeScreen(root: string, outDir: string): Promise<void> {
  const icons = resolve(root, "packaging/build/linux-icons");
  for (const [from, to] of [
    [resolve(root, "src/web/app.webmanifest"), "app.webmanifest"],
    [resolve(icons, "192x192.png"), "icon-192.png"],
    [resolve(icons, "512x512.png"), "icon-512.png"],
    // An iPhone fills a transparent corner with black, so it takes its own app's square icon.
    [resolve(root, APPLE_ICON), "icon-apple.png"],
  ] as const)
    await copyFile(from, resolve(outDir, to));
}

const APPLE_ICON = "ios/Infinitary/InfinitaryApp/Assets.xcassets/AppIcon.appiconset/AppIcon.png";

/** A message the page's catalog lacks builds into a call of nothing, which only the person would meet. */
const refuseMissing: NonNullable<NonNullable<BuildOptions["rollupOptions"]>["onwarn"]> = (warning, say) => {
  if (warning.code === "MISSING_EXPORT") throw new Error(warning.message);
  say(warning);
};

/** The browsers a person opens the door in: current Chromium, Firefox and Safari. */
const TARGET = ["chrome120", "firefox120", "safari17"];

async function buildPage(root: string, outDir: string): Promise<void> {
  await build({
    configFile: false,
    root,
    mode: "production",
    logLevel: "warn",
    publicDir: false,
    plugins: [inlineCatalogPlugin(root)],
    resolve: { alias: { "@shared": resolve(root, "src/shared") } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      sourcemap: false,
      modulePreload: false,
      reportCompressedSize: false,
      target: TARGET,
      rollupOptions: {
        onwarn: refuseMissing,
        input: { bridge: resolve(root, "src/web/bridge.ts") },
        preserveEntrySignatures: false,
        output: { format: "es", entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js" },
      },
    },
  });
}

/** Builds the bridge beside the window's own build; a dev server serves no browser door page of its own. */
export function webBridgePlugin(root: string, outDir: string): Plugin {
  return {
    name: "inf-web-bridge",
    apply: "build",
    async buildStart() {
      await buildWebBridge(root, outDir);
    },
  };
}
