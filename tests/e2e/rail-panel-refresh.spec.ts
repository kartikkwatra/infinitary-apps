import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { appPathsFor } from "../../src/core/paths";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { frameIn, panelBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { recordPanel } from "./panelRecorder";

/**
 * INF-21957: a rail panel must never show empty for a moment while it
 * refreshes, so it keeps what it shows while its page is replaced.
 *
 * Data: two personal panels in a fresh data folder, each saying
 * what its store holds, and null before its first read, as
 * personal panels do. Tally is folded; Builds is open. Done when no frame drawn while
 * Tally's page is born again, or while Builds takes a saved file, lost the
 * header's words or the page. Portable: the same window on Linux and the Mac.
 * Shared resources: none.
 */

const PANEL = `import type { PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";
export default function Panel({ store, rail }: PanelProps) {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    const read = () =>
      void store.get("n").then((value) => setN(typeof value === "number" ? value : null));
    read();
    return store.subscribe((key) => { if (key === "n") read(); });
  }, [store]);
  useEffect(() => { rail?.summarize(n === null ? null : [{ text: n + " waiting" }]); }, [n, rail]);
  return <p>{n === null ? "" : n + " builds wait"}</p>;
}
`;

/** Past the 15 seconds a folded panel's page is kept at rest, with room for a busy computer. */
const LET_GO_MS = 60_000;

let app: LaunchedApp | undefined;
test.afterEach(async () => {
  await app?.close();
  await app?.mockProvider?.close();
  app = undefined;
});

test("a panel's header and page never go blank while its page is replaced", async () => {
  test.setTimeout(LET_GO_MS + 120_000);
  const userDataDir = scratchDir("infinitary-e2e-rail-refresh-");
  const workspace = appPathsFor(userDataDir).personalWorkspaceDir;
  const db = openDatabase(userDataDir);
  for (const [id, title] of [
    ["tally", "Tally"],
    ["builds", "Builds"],
  ] as const) {
    mkdirSync(join(workspace, id), { recursive: true });
    writeFileSync(
      join(workspace, id, "manifest.json"),
      JSON.stringify({
        title,
        placement: { x: "left", y: "top" },
        size: "content",
        presence: { always: true },
      }),
    );
    writeFileSync(join(workspace, id, "panel.tsx"), PANEL);
    db.prepare(
      "INSERT INTO plugin_kv (extension_id, key, value, updated_at) VALUES (?, 'n', '3', ?)",
    ).run(id, Date.now());
  }
  db.close();
  app = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = app;
  await page.evaluate(async () => {
    const layout = await window.infinitary.settings.getLayout();
    await window.infinitary.settings.setLayout({
      ...layout,
      collapsedPanels: { ...layout.collapsedPanels, tally: true, builds: false },
    });
  });
  await page.reload();
  const tally = page.locator('[data-side-panel="tally"] header');
  await expect(tally).toContainText("3 waiting", { timeout: 30_000 });
  await expect(panelBody(page, "builds").getByText("3 builds wait")).toBeVisible();

  await test.step("a folded panel's page is let go, and born again at a touch", async () => {
    const pages = frameIn(page.locator('[data-side-panel="tally"]'));
    await expect(pages).toHaveCount(0, { timeout: LET_GO_MS });
    await expect(tally).toContainText("3 waiting");
    const moments = await recordPanel(page, "tally", async () => {
      await page.mouse.move(600, 40);
      await page.mouse.move(606, 43);
      await expect(pages).toHaveCount(1);
      // The new page has read its store once the header says what is written there now.
      await page.evaluate(() =>
        window.infinitary.plugins.db.request({
          op: "set",
          extensionId: "tally",
          key: "n",
          value: 4,
        }),
      );
      await expect(tally).toContainText("4 waiting", { timeout: 20_000 });
    });
    expect(moments.filter(({ head }) => !/[34] waiting/.test(head))).toEqual([]);
  });

  await test.step("an open panel takes a saved file", async () => {
    const moments = await recordPanel(page, "builds", async () => {
      writeFileSync(
        join(workspace, "builds", "panel.tsx"),
        PANEL.replace("builds wait", "builds are waiting"),
      );
      await expect(panelBody(page, "builds").getByText("3 builds are waiting")).toBeVisible({
        timeout: 30_000,
      });
    });
    expect(moments.filter(({ page: shows }) => shows !== "drawn")).toEqual([]);
  });
});
