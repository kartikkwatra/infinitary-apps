import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";
import { type Plugin, transformWithEsbuild } from "vite";
import {
  BROWSER_COPY_BRIDGE,
  BROWSER_COPY_LIST,
  type BrowserCopy,
  browserCopyId,
  sha256,
} from "../src/core/connection/browserCopy";

const pack = promisify(brotliCompress);

/**
 * Makes one of the window's scripts or style sheets smaller. Every function
 * keeps the name its script gives it: a stack trace in WebKit, which every
 * iPhone browser runs on, shows that name, never the one `keepNames`
 * restores. So a script loses only its comments and spacing: esbuild's
 * `minifySyntax` drops the name of a function expression that never uses it,
 * such as `memo(function Card() {})`.
 */
async function minified(path: string, source: string): Promise<string> {
  const css = path.endsWith(".css");
  const { code } = await transformWithEsbuild(source, path, {
    loader: css ? "css" : "js",
    ...(css ? {} : { format: "esm" as const }),
    minifyWhitespace: true,
    minifySyntax: css,
    charset: "ascii",
    sourcemap: false,
  });
  return code;
}

async function filesIn(folder: string): Promise<string[]> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  return found
    .filter((each) => each.isFile())
    .map((each) => relative(folder, join(each.parentPath, each.name)).split(sep).join("/"))
    .sort();
}

/**
 * Writes the browser door's packed copy (docs/browser-door.md, "The files a
 * browser keeps"): every script and style sheet of the window's build and
 * the page's entry, smaller and in Brotli, and the list of them all. The
 * window's own files stay as they are, and a file that is neither, such as a
 * typeface, is listed and served from there.
 */
export async function writeBrowserCopy(folders: {
  renderer: string;
  web: string;
  copy: string;
}): Promise<void> {
  const files: BrowserCopy["files"] = {};
  const add = async (path: string, plain: Buffer) => {
    const packed = await pack(plain, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
        [constants.BROTLI_PARAM_SIZE_HINT]: plain.length,
      },
    });
    const at = join(folders.copy, `${path}.br`);
    await mkdir(dirname(at), { recursive: true });
    await writeFile(at, packed);
    files[path] = { packed: true, sha256: sha256(packed) };
  };
  await rm(folders.copy, { recursive: true, force: true });
  const built = (await filesIn(folders.renderer)).filter((path) => path.startsWith("assets/"));
  await Promise.all([
    ...built.map(async (path) => {
      const bytes = await readFile(join(folders.renderer, path));
      if (/\.(m?js|css)$/.test(path))
        return add(path, Buffer.from(await minified(path, bytes.toString("utf8"))));
      files[path] = { packed: false, sha256: sha256(bytes) };
    }),
    // Built small already (scripts/web-bridge.ts).
    readFile(join(folders.web, "bridge.js")).then((bytes) => add(BROWSER_COPY_BRIDGE, bytes)),
  ]);
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
  const list: BrowserCopy = { id: browserCopyId(sorted), files: sorted };
  await writeFile(join(folders.copy, BROWSER_COPY_LIST), JSON.stringify(list));
}

/** Writes the copy once the window's build, and the page's entry beside it, are on disk. */
export function browserCopyPlugin(root: string): Plugin {
  return {
    name: "inf-browser-copy",
    apply: "build",
    writeBundle: {
      order: "post",
      sequential: true,
      handler: () =>
        writeBrowserCopy({
          renderer: resolve(root, "out/renderer"),
          web: resolve(root, "out/web"),
          copy: resolve(root, "out/browser"),
        }),
    },
  };
}
