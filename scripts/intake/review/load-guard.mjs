/**
 * Loaded before each of main's checks that reads a stranger's change (./checks.ts), and by every
 * Node program such a check starts, through NODE_OPTIONS. The checks read the change's files as
 * data; this refuses to load any of them as code, however a check asks: an import, one worked out
 * while it runs, or a `require`. It refuses Vite and code written into an address too, since both
 * run a file's code without loading the file here. Each refusal is written down, because a check
 * may catch the error and go on as if it had passed.
 */

import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const { written, refusals } = JSON.parse(readFileSync(process.env.INTAKE_LOAD_GUARD, "utf8"));
const theirs = new Set(written);

function refuse(what) {
  appendFileSync(refusals, `${JSON.stringify(what)}\n`);
  throw new Error(`Not loaded while a stranger's change is read: ${what}`);
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "vite" || specifier.startsWith("vite/")) refuse("vite");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("data:")) refuse("code written into an address");
    if (url.startsWith("file:")) {
      const file = realpathSync(fileURLToPath(url));
      // A JSON module is only ever data.
      if (theirs.has(file) && !file.endsWith(".json")) refuse(file);
    }
    return next(url, context);
  },
});
