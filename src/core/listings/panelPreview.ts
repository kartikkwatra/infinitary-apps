import { randomUUID } from "node:crypto";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { type PanelPreviewJob, type PanelSamples, panelSamplesSchema } from "@shared/panelPreview";
import {
  PANEL_PREVIEW_THEMES,
  type PanelPreviewTheme,
  panelPreviewFile,
} from "@shared/panelPreviewFiles";
import { personalIdSchema } from "@shared/personal/storeRequest";
import type { PluginCapabilities } from "@shared/plugins/manifest";
import { zodRefusal } from "@shared/zodRefusal";
import { previewRefusal } from "../../../scripts/registry/inside.mjs";
import { pngSize } from "../../../scripts/registry/pictures.mjs";
import { guardMatches, type HeldIdentifier } from "../feedback/guard";
import { readPanelGraph } from "../personal/panelGraph";
import { checkPluginTree } from "../plugins/installTree";
import { copyPlainTree, PluginSourceError } from "../plugins/pluginSource";

import { type PreviewPixels, previewPng } from "./previewPng";

/**
 * The made-up-data side of `capture_panel` (docs/listing-share.md, "A panel's pictures"): a panel folder
 * drawn from the answers a crewmate wrote, once in each theme, saved in that folder under the names the
 * registry reads. It never opens the panel the person uses: the folder is copied and compiled apart, and
 * the drawing (`PanelPreviewer`) is handed the compiled files and the answers, so it has no way to a real
 * read, store or integration.
 */

/** Draws one compiled panel from its samples; the host's hidden window (src/main/panelPreviewWindow.ts). */
export type PanelPreviewer = (
  ask: { job: PanelPreviewJob; files: ReadonlyMap<string, Uint8Array> },
  signal?: AbortSignal,
) => Promise<PanelPreviewShot>;

export type PanelPreviewShot =
  | { pixels: PreviewPixels; cut: boolean; unanswered: string[] }
  | { stopped: string; unanswered?: string[] };

export type PanelPreviewImage = {
  theme: PanelPreviewTheme;
  path: string;
  width: number;
  height: number;
  /** base64-encoded PNG. */
  data: string;
  mimeType: "image/png";
};

export type PanelPreviewResult =
  | {
      ok: true;
      images: PanelPreviewImage[];
      cut: boolean;
      unanswered: string[];
      /** The folder already held these very pictures. */
      same?: true;
    }
  | { ok: false; reason: string; unanswered?: string[] };

export type PanelPreviewHost = {
  draw: PanelPreviewer;
  /** Everything the app holds about the person that a public picture should not show. */
  held: () => Promise<HeldIdentifier[]>;
  /** The account the panel goes under, whose login is public with it. */
  login: () => string | undefined;
  /** The folders the person's own panels and runbooks run from. */
  live: () => Promise<string[]>;
  /** Told the samples and the pictures they made, once both are saved. */
  saved?: (samples: PanelSamples, pictures: readonly Buffer[]) => Promise<void>;
  /** An app folder for this drawing alone, removed when it ends. */
  scratch: string;
};

/** Names set aside for examples (RFC 2606), which belong to nobody. */
const EXAMPLE_EMAIL =
  /@(?:[\w-]+\.)*(?:example\.(?:com|net|org)|[\w-]+\.(?:example|test|invalid))$/i;

// i18n-exempt: capture_panel's answers are read by a crewmate, in English
const SAY = {
  paths: "name the panel's folder and the samples file by their full paths",
  live: "that is the panel the captain uses; copy its folder and name the copy",
  id: (id: string) => `"${id}" is no panel id; name the folder as the panel is`,
  unread: (why: string) => `the samples file could not be read as JSON: ${why}`,
  shape: (why: string) => `the samples file does not fit: ${why}`,
  undeclared: (names: string[]) =>
    `the samples answer what the panel's manifest does not ask for: ${names.join(", ")}`,
  personal: (names: string[]) =>
    `the samples hold what may be the captain's own: ${names.join(", ")}. Make every name, address and path up; an email goes at example.com`,
  stopped: (theme: PanelPreviewTheme, why: string) => `in the ${theme} theme, ${why}`,
  read: (name: string) => `the read ${name}`,
  held: (text: string, kind: string) =>
    kind === "key" ? "a key" : `${JSON.stringify(text)}, a ${kind}`,
  refused: (theme: PanelPreviewTheme, why: string) => `the ${theme} picture ${why}`,
  undrawn: (why: string) => `it could not be drawn: ${why}`,
};

function undeclared(samples: PanelSamples, granted: PluginCapabilities): string[] {
  const reads = new Set<string>([
    ...(granted.reads ?? []),
    ...(granted.sql?.length ? ["sql"] : []),
  ]);
  const uses = granted.integrations ?? [];
  const calls = samples.integrations.filter(
    ({ name, action }) =>
      !uses.some(
        (use) =>
          use.integration.trim().toLowerCase() === name.trim().toLowerCase() &&
          (use.actions ?? []).includes(action),
      ),
  );
  return [
    ...samples.reads.filter(({ read }) => !reads.has(read)).map(({ read }) => SAY.read(read)),
    ...calls.map(({ name, action }) => `${action} of ${name}`),
  ];
}

/** The samples' own words, one to a line: JSON's escapes would hide a name after a line break and a Windows path. */
function wordsOf(value: unknown, label = ""): string[] {
  if (value === null || typeof value !== "object") return [`${label}${String(value)}`];
  if (Array.isArray(value)) return value.flatMap((one) => wordsOf(one, label));
  return Object.entries(value).flatMap(([key, one]) => [key, ...wordsOf(one, `${key}: `)]);
}

/**
 * What the crewmate made up. The format's own keys, and the reads, actions and connections a sample names,
 * are not theirs to reword: `undeclared` holds those names to the manifest, which the share check reads.
 */
const madeUp = ({ reads, store, integrations }: PanelSamples) => [
  store,
  ...reads.map(({ args, answer }) => [args ?? [], answer]),
  ...integrations.map(({ input, answer }) => [input ?? [], answer]),
];

/** Whatever in the samples the app knows as the person's, or that looks like someone's real address. */
async function personal(samples: PanelSamples, host: PanelPreviewHost): Promise<string[]> {
  const login = host.login()?.toLowerCase();
  const held = (await host.held()).filter(({ value }) => value.toLowerCase() !== login);
  return guardMatches(wordsOf(madeUp(samples)).join("\n"), held)
    .filter(({ kind, text }) => kind !== "email address" || !EXAMPLE_EMAIL.test(text))
    .map(({ kind, text }) => SAY.held(text, kind));
}

/** Whether `folder`, or where it would be made, is one of `roots` or inside one. */
export async function insideAny(folder: string, roots: readonly string[]): Promise<boolean> {
  let standing = folder;
  let real = await realpath(standing).catch(() => undefined);
  while (real === undefined && dirname(standing) !== standing) {
    standing = dirname(standing);
    real = await realpath(standing).catch(() => undefined);
  }
  if (real === undefined) return false;
  for (const own of roots) {
    const root = await realpath(own).catch(() => undefined);
    if (root === undefined) continue;
    const inside = relative(root, real);
    if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) return true;
  }
  return false;
}

const errorWords = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Draws and saves both pictures, or neither. */
export async function savePanelPreviews(
  input: { folder: string; samples: string },
  host: PanelPreviewHost,
  signal?: AbortSignal,
): Promise<PanelPreviewResult> {
  if (!isAbsolute(input.folder) || !isAbsolute(input.samples))
    return { ok: false, reason: SAY.paths };
  const id = basename(input.folder);
  if (!personalIdSchema.safeParse(id).success) return { ok: false, reason: SAY.id(id) };
  let written: unknown;
  try {
    if (await insideAny(input.folder, await host.live())) return { ok: false, reason: SAY.live };
    written = JSON.parse(await readFile(input.samples, "utf8"));
  } catch (error) {
    return { ok: false, reason: SAY.unread(errorWords(error)) };
  }
  const parsed = panelSamplesSchema.safeParse(written);
  if (!parsed.success)
    return {
      ok: false,
      reason: SAY.shape(zodRefusal(parsed.error, { input: written, root: "samples" })),
    };
  const samples = parsed.data;
  try {
    const own = await personal(samples, host);
    if (own.length > 0) return { ok: false, reason: SAY.personal(own) };
    const tree = join(host.scratch, id);
    const cacheRoot = join(host.scratch, "compiled");
    await copyPlainTree(input.folder, tree);
    const checked = await checkPluginTree(tree, id, cacheRoot, { fromFolder: true });
    if ("refusal" in checked) return { ok: false, reason: `${checked.refusal} ${checked.fix}` };
    const { manifest, capabilities, panelVersion } = checked;
    const extra = undeclared(samples, capabilities);
    if (extra.length > 0) return { ok: false, reason: SAY.undeclared(extra) };
    const files = await readPanelGraph(join(cacheRoot, id, panelVersion));
    const images: PanelPreviewImage[] = [];
    const unanswered = new Set<string>();
    let cut = false;
    for (const theme of PANEL_PREVIEW_THEMES) {
      signal?.throwIfAborted();
      const job: PanelPreviewJob = {
        id,
        title: manifest.title ?? id,
        theme,
        size: manifest.size ?? "content",
        header: manifest.header ?? [],
        config: {
          id,
          reads: manifest.reads ?? [],
          sql: manifest.sql ?? [],
          ...(manifest.moves ? { moves: true } : {}),
          ...(manifest.actions?.length ? { settings: true } : {}),
        },
        samples,
      };
      const shot = await host.draw({ job, files }, signal);
      for (const ask of shot.unanswered ?? []) unanswered.add(ask);
      if ("stopped" in shot)
        return {
          ok: false,
          reason: SAY.stopped(theme, shot.stopped),
          unanswered: [...unanswered],
        };
      const png = await previewPng(shot.pixels);
      const refused = previewRefusal(png);
      if (refused) return { ok: false, reason: SAY.refused(theme, refused) };
      const size = pngSize(png) as { width: number; height: number };
      cut ||= shot.cut || size.height < shot.pixels.height;
      images.push({
        theme,
        path: join(input.folder, panelPreviewFile(theme)),
        ...size,
        data: png.toString("base64"),
        mimeType: "image/png",
      });
    }
    let same = true;
    for (const image of images) {
      const bytes = Buffer.from(image.data, "base64");
      if ((await readFile(image.path).catch(() => undefined))?.equals(bytes)) continue;
      same = false;
      // Renamed into place, so a file that is a link is replaced and never written through.
      const next = join(input.folder, `.${randomUUID()}.png`);
      await writeFile(next, bytes, { flag: "wx" });
      await rename(next, image.path);
    }
    await host.saved?.(
      samples,
      images.map(({ data }) => Buffer.from(data, "base64")),
    );
    return {
      ok: true,
      images,
      cut,
      unanswered: [...unanswered],
      ...(same ? { same: true as const } : {}),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    const why = errorWords(error).replace(/[.\s]+$/, "");
    return { ok: false, reason: error instanceof PluginSourceError ? why : SAY.undrawn(why) };
  } finally {
    await rm(host.scratch, { recursive: true, force: true });
  }
}
