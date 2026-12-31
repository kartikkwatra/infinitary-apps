import type { ThisMac } from "@shared/devices";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { EU, waitingOnEu } from "./mcpRefill";

/**
 * Outside issue #2030: while an MCP server's sign-in waits on a first mate on
 * another computer, its form takes the address the browser ended on, whether
 * or not this computer listens for the browser, and says when the browser's
 * own return was refused. Enter in the field sends the address and never adds
 * the server a second time.
 */
const controlling = (
  signInReturn: Extract<ThisMac, { role: "view" }>["signInReturn"],
): Extract<ThisMac, { role: "view" }> => ({
  role: "view",
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
  signInReturn,
});

test("an MCP server's wait takes the address the browser ended on and says a return was refused", async () => {
  const { bridge, form } = await waitingOnEu(controlling({ id: "return-1", caught: true }));
  const field = form.getByRole("textbox", { name: /address/i });
  await expect.element(field).toBeVisible();
  await expect.element(form.getByText(/did not finish the sign-in/)).toBeVisible();

  bridge.push(
    "inf:devices:this-mac",
    controlling({ id: "return-1", caught: false, refused: "not-taken" }),
  );
  await expect
    .element(form.getByText("Mac mini did not take the sign-in your browser brought back"))
    .toBeVisible();

  // In a web browser the request check alone answers a too long address, in words for no person.
  bridge.answer("inf:integrations:sign-in-return", () => {
    throw new Error("Rejected inf:integrations:sign-in-return: address is longer than 16384");
  });
  await userEvent.fill(field, `http://127.0.0.1:53817/callback?code=${"c".repeat(17_000)}`);
  await userEvent.keyboard("{Enter}");
  await expect
    .element(form.getByRole("alert"))
    .toHaveTextContent("longer than 16,384 characters, more than Infinitary takes");

  // An older first mate's refusal, as Electron wraps it on its way to the window.
  const older =
    "The address your browser brought back is too long for the version of Infinitary on Mac mini. Update Infinitary there, then connect again.";
  bridge.answer("inf:integrations:sign-in-return", () => {
    throw new Error(
      `Error invoking remote method 'inf:integrations:sign-in-return': Error: ${older}`,
    );
  });
  await userEvent.fill(field, `http://127.0.0.1:53817/callback?code=${"c".repeat(6_000)}`);
  await userEvent.keyboard("{Enter}");
  await expect.element(form.getByRole("alert")).toHaveTextContent(older);
  expect(form.getByRole("alert").element().textContent).toBe(older);

  bridge.answer("inf:integrations:sign-in-return", { status: 200, page: "Signed in." });
  const address = `https://127.0.0.1:53817/callback?state=s1&code=${"c".repeat(6_000)}`;
  await userEvent.fill(field, address);
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:integrations:sign-in-return").at(-1))
    .toEqual([{ id: "return-1", address }]);
  expect(bridge.requests("inf:integrations:add")).toHaveLength(1);
  expect(bridge.requests("inf:integrations:add")[0]?.[0]).toMatchObject({ name: EU.name });
});
