import { expect, test } from "vitest";
import { born, draws, frames, inPage, mounts, notesDrawn, onScreen } from "./notesPages";
import { notesFailedText } from "./notesPanel";

/**
 * INF-21957: a rail panel must never show empty for a moment while it refreshes.
 * A panel's old page was dropped as its new one was asked for, so its place
 * stood blank until the new one had drawn.
 */

test("a panel's page stays on screen until the page that replaces it has drawn", async () => {
  let refuse = false;
  const { bridge, unmounted, save, saved, first } = await notesDrawn((mount) =>
    refuse ? { refused: "no-entry" } : mount,
  );

  // Born and answering, with nothing drawn: the first page is still the one to see.
  const second = await saved(first);
  await born(second);
  await new Promise((done) => setTimeout(done, 600));
  expect(onScreen()).toEqual([first]);
  expect(frames().map((frame) => frame.inert)).toEqual([false, true]);
  expect(unmounted).not.toContain(first);
  await draws(second, 120);
  await expect.poll(mounts).toEqual([second]);
  expect(onScreen()).toEqual([second]);
  await expect.poll(() => frames()[0]?.offsetHeight).toBe(120);
  await expect.poll(() => unmounted).toContain(first);

  // A newer version replaces the page that waits, not the one on screen.
  const passed = await saved(second);
  save();
  await expect.poll(() => mounts().length === 2 && mounts()[1] !== passed).toBe(true);
  expect(onScreen()).toEqual([second]);
  await expect.poll(() => unmounted).toContain(passed);
  const third = mounts()[1];
  await born(third);
  await draws(third, 120);
  await expect.poll(mounts).toEqual([third]);

  // A new page that has nothing to show takes its place, as an empty panel.
  const empty = await saved(third);
  await born(empty);
  await draws(empty, 0);
  await expect.poll(mounts).toEqual([empty]);

  // A version that cannot be opened says so.
  refuse = true;
  save();
  await expect.poll(notesFailedText).not.toBe("");
  expect(frames()).toEqual([]);

  // A page that stopped answering is not kept for the one that replaces it.
  // The watchdog's questions from this page's mount on are all answered, once it
  // has drawn: a question left open stops its count for good, and one answered
  // sooner starts it, which gives up a page not born within about 5 s.
  let answerAlive = () => {};
  const alive = new Promise<{ ok: true }>((done) => {
    answerAlive = () => done({ ok: true });
  });
  bridge.answer("inf:frames:alive", () => alive);
  refuse = false;
  save();
  await expect.poll(() => frames().length).toBe(1);
  const [stuck] = mounts();
  await born(stuck);
  await draws(stuck, 90);
  await expect.poll(onScreen).toEqual([stuck]);
  answerAlive();
  await inPage(stuck, "() => { window.stuck = true; }");
  await expect.poll(() => mounts().includes(stuck), { timeout: 20_000 }).toBe(false);
}, 60_000);
