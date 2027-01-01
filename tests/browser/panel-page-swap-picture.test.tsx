import { expect, test } from "vitest";
import { panelMeasureScript, panelSnapshotScript } from "../../src/main/host/panelCaptureScripts";
import { born, draws, mounts, notesDrawn } from "./notesPages";

/**
 * docs/ui-plugins.md, `capture_panel`: a crewmate's picture of a docked panel is
 * of its newest version alone, though two of its pages stand in the rail for a moment.
 */
test("a picture of the panel waits for its newer page and never holds both", async () => {
  let serve = () => {};
  let hold = false;
  const { save, first } = await notesDrawn((mount) =>
    hold
      ? new Promise((done) => {
          serve = () => done(mount);
        })
      : mount,
  );
  const read = <T,>(script: string): T => new Function(`return ${script}`)() as T;
  const renewing = () => read<{ renewing: boolean }>(panelMeasureScript("notes")).renewing;
  const pictured = async () =>
    (
      await read<Promise<{ frames: { height: number }[] }>>(panelSnapshotScript("notes"))
    ).frames.map(({ height }) => height);
  expect(renewing()).toBe(false);

  hold = true;
  save();
  await expect.poll(renewing).toBe(true);
  expect(mounts()).toEqual([first]);
  serve();
  await expect.poll(() => mounts().length).toBe(2);
  const second = mounts()[1];
  expect(renewing()).toBe(true);
  expect(await pictured()).toEqual([90]);
  await born(second);
  await draws(second, 120);
  await expect.poll(mounts).toEqual([second]);
  await expect.poll(renewing).toBe(false);
  expect(await pictured()).toEqual([120]);
}, 60_000);
