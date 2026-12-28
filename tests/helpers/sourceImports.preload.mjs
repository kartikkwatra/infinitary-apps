// Lets a child process a test starts load the app's own source files as they are: an import with
// no extension finds its `.ts` file, and `@core/` and `@shared/` find their folders under `src/`,
// as the build resolves them. TypeScript itself turns each file into JavaScript, as Node only
// strips types, refusing the constructor parameter properties the source uses, and Node 26 removed
// the flag that turned them (`--experimental-transform-types`). Only tests pass this preload; the
// app never does.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const ALIASES = { "@core/": "core", "@shared/": "shared" };

// Loaded at the first source file, never at the start: each worker thread runs this preload too,
// and one that loads no source file would wait for the whole compiler.
let typescript = null;
const javascript = (file) => {
  typescript ??= createRequire(import.meta.url)("typescript");
  return typescript.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      module: typescript.ModuleKind.ESNext,
      target: typescript.ScriptTarget.ES2023,
    },
  }).outputText;
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    let base = null;
    for (const [alias, folder] of Object.entries(ALIASES))
      if (specifier.startsWith(alias)) base = join(SRC, folder, specifier.slice(alias.length));
    if (
      base === null &&
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    )
      base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
    if (base !== null && !/\.[cm]?[jt]sx?$/.test(base))
      for (const candidate of [`${base}.ts`, join(base, "index.ts")])
        if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !/\.m?ts$/.test(url)) return nextLoad(url, context);
    return { format: "module", source: javascript(fileURLToPath(url)), shortCircuit: true };
  },
});
