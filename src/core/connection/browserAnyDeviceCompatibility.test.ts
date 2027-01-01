import type { BrowsersView } from "@shared/browsers";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// The switch that lets any device open the web address (docs/browser-door.md,
// "Any device"; `browser-any-device`), from the captain's pick of a private
// address with one: a view from before reads the browsers list strictly, so it
// is answered and pushed the list without the switch and its address.
it("leaves the any-device switch out of the browsers list for a view without the change", async () => {
  const said: BrowsersView = {
    browsers: [
      {
        id: "browser-4b7d1e2a-9c3f-4e6a-8d21-5f0c7b9a3e14",
        name: "Safari on an iPad",
        pairedAt: 1_766_242_800_000,
        connected: true,
        tailscaleCaller: "alex-ipad",
      },
    ],
    tailscale: { state: "ready", name: "infinitary-studio.tail4f2a9c.ts.net" },
    allowed: true,
  };
  const view: BrowsersView = {
    ...said,
    anyDevice: { state: "open" },
    address: "https://infinitary-studio.tail4f2a9c.ts.net",
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:browsers:list") return view;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: ["browser-door-tailnet"] });
  const current = await connectClient(grant, {
    changes: ["browser-door-tailnet", "browser-any-device"],
  });
  expect(await older.invoke("inf:browsers:list", [])).toEqual(said);
  expect(await current.invoke("inf:browsers:list", [])).toEqual(view);
  at.events.emit("inf:browsers", view);
  const pushed = (push: { channel: string }) => push.channel === "inf:browsers";
  expect((await older.push(pushed)).payload).toEqual(said);
  expect((await current.push(pushed)).payload).toEqual(view);
  await older.close();
  await current.close();
});
