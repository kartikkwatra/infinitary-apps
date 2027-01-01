import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { build, type Plugin } from "vite";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";
import { printErrors, staleGeneratedFile } from "./github-errors.ts";
import { COMPILED_PATH, inlineCatalogPlugin } from "./generate-messages.ts";
import { HOST_MODULES, PHONE_CARD_CATALOG, PHONE_CARD_CATALOG_GLOBAL, strayModules } from "./phone-card-modules.ts";
import { ANDROID_ASSETS, ANDROID_WEBVIEW_TARGET } from "./phone-android.ts";

/**
 * INF-64 piece 4: bundle the actual desktop bridge/styles, not a second form implementation.
 * The bundle stays unminified (INF-3066): a readable file lets parallel changes to the card code merge line by line instead of conflicting on one long line.
 */
const directory = join(REPO_ROOT, "ios/Infinitary/InfinitaryApp/CardAssets");
/** The Android app's copy, built for the Android System WebView's Chromium (docs/android-build.md, "Generated files"). */
const androidDirectory = join(REPO_ROOT, ANDROID_ASSETS, "cards");
const check = process.argv.includes("--check");
/** Writes a bundle; with `--check` writes none, so only the committed record below is compared. */
function keep(name: string, contents: string | Buffer, into = directory) {
  if (check) return;
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, name), contents);
}
/** The repository files each iPhone script is built from, by file name, which the phone chooser reads. */
const modules: Record<string, string[]> = {};
/**
 * The modules a host reads from the catalog file, by their resolved paths, and the catalog file's export each becomes:
 * the catalog, and the language state, which must be one copy for the catalog's messages and the host's
 * `setCurrentLanguage` to agree.
 */
const SHARED_MODULES: Record<string, string> = {
  [join(REPO_ROOT, COMPILED_PATH)]: "catalog",
  [join(REPO_ROOT, "src/shared/i18n/current.ts")]: "current",
};
/** Points every import of a shared module, by whatever specifier, at the catalog file's global. */
function sharedCatalogPlugin(): Plugin {
  return {
    name: "phone-card-catalog",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const shared = resolved && SHARED_MODULES[resolved.id.split("?")[0]!];
      return shared ? { id: `${PHONE_CARD_CATALOG_GLOBAL}.${shared}`, external: true } : null;
    },
  };
}
/**
 * The repository file a module id names. Undefined for a plugin's virtual module, which starts with a NUL byte, an
 * external, which is the catalog file's global, and a dependency, which is no file a change edits. An import's query
 * (`?raw`) names no file.
 */
function repoFile(id: string): string | undefined {
  if (id.startsWith("\0") || id.startsWith(`${PHONE_CARD_CATALOG_GLOBAL}.`)) return undefined;
  const path = relative(REPO_ROOT, id.replace(/\?.*$/, ""));
  return path.startsWith("..") || path.includes("node_modules/") ? undefined : path;
}
const repoFiles = (ids: readonly string[]) => ids.map(repoFile).filter((path) => path !== undefined);
const globals = Object.fromEntries(Object.values(SHARED_MODULES).map((name) => [`${PHONE_CARD_CATALOG_GLOBAL}.${name}`, `${PHONE_CARD_CATALOG_GLOBAL}.${name}`]));
/**
 * One page's script, bundled from its entry as one readable classic script. The catalog file carries the catalog whole
 * (docs/i18n.md, "The catalog"); a host takes it from the catalog file's global, which its page loads first.
 */
async function bundle(entry: string, name: string, file: string, target = "safari18", into = directory) {
  const catalog = file === PHONE_CARD_CATALOG;
  const imports = new Map<string, readonly string[]>();
  const readImports: Plugin = {
    name: "phone-card-imports",
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const path = repoFile(id);
        const module = this.getModuleInfo(id);
        if (path && module) imports.set(path, repoFiles([...module.importedIds, ...module.dynamicallyImportedIds]));
      }
    },
  };
  const result = await build({
    configFile: false, root: REPO_ROOT, logLevel: "error",
    plugins: [catalog ? inlineCatalogPlugin(REPO_ROOT) : sharedCatalogPlugin(), readImports],
    resolve: { alias: { "@shared": join(REPO_ROOT, "src/shared") } },
    build: { write: false, minify: false, target, lib: {
      entry: join(REPO_ROOT, "ios/Infinitary/CardRuntime", entry), name, formats: ["iife"],
    },
    // The catalog file's exports are an ES module's namespace already, so a host reads them with no copy.
    rollupOptions: catalog ? {} : { output: { globals, interop: "esModule" } } },
  });
  const chunk = Array.isArray(result) ? result[0]?.output[0] : undefined;
  if (chunk?.type !== "chunk") throw new Error(`The phone bundle ${file} produced no script`);
  const carried = repoFiles(chunk.moduleIds).sort();
  if (!catalog) {
    const strays = strayModules(join("ios/Infinitary/CardRuntime", entry), carried, imports);
    if (strays.length) {
      printErrors(strays, { title: "Not card code" });
      throw new Error(`${file} would carry modules that are not card code`);
    }
  }
  keep(file, chunk.code, into);
  if (into === directory) modules[file] = carried;
}
for (const [target, into] of [["safari18", directory], [ANDROID_WEBVIEW_TARGET, androidDirectory]] as const) {
  await bundle("cardCatalog.ts", PHONE_CARD_CATALOG_GLOBAL, PHONE_CARD_CATALOG, target, into);
  await bundle("cardHost.ts", "PhoneCardHost", "CardHost.generated.js", target, into);
  // INF-3830 piece 2: the parent page of each of the captain's panels, built from the desktop's frame controller.
  await bundle("panelHost.ts", "PhonePanelHost", "PanelHost.generated.js", target, into);
}
// --files-only is a build writing its files: the committed record is a change's own to write.
if (!process.argv.includes("--files-only")) {
  const record = `${JSON.stringify(modules, null, 2)}\n`;
  if (!check) writeFileSync(join(REPO_ROOT, HOST_MODULES), record);
  else if (readFileSync(join(REPO_ROOT, HOST_MODULES), "utf8") !== record)
    throw staleGeneratedFile(HOST_MODULES, "node scripts/generate-phone-cards.ts");
}
const runner = await openModuleRunner();
try {
  const { frameFontFileNames } = await runner.import<{ frameFontFileNames(): string[] }>(join(REPO_ROOT, "src/renderer/src/plugins/frames/frameStylesheet.ts"));
  for (const name of frameFontFileNames())
    for (const into of [directory, androidDirectory]) keep(name, readFileSync(join(REPO_ROOT, "src/renderer/src/design/assets/fonts", name)), into);
} finally { await runner.close(); }
