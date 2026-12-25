import { randomUUID } from "node:crypto";
import { asAView } from "@core/askedFromAView";
import { hostEnv } from "@core/hostEnv";
import { makeApproverKey } from "@core/secrets/approverKey";
import type { ApprovalDevice } from "@core/secrets/authority";
import { MOVE_FROM_A_VIEW } from "@core/secrets/fromAWindow";
import type { MoveWindow } from "@core/secrets/moveApproval";
import { ProtectedSecrets } from "@core/secrets/protected";
import { makeLock } from "@core/standby/sealedSecrets";
import type { MoveChallenge } from "@shared/homeMove";
import { invokeContract, parseInvokeRequest } from "@shared/ipc";
import { expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MacApprover } from "./macApprover";

// Signed transfer choice: only the enrolled controller that pressed Move now can authorize this move and lock, once.
it("spends only a fresh desktop signature for this move, home, enrollment and destination", async () => {
  const paired = randomUUID();
  const custody = disposableCustody();
  const key = await makeApproverKey(custody);
  if (!key) throw new Error("Could not create an approval key");
  const approver = {
    paired,
    device: key.device,
    publicKey: key.publicKey,
    generation: 1,
    label: "Laptop",
  };
  let now = Date.now();
  let sourcePrompts = 0;
  const owner = await ProtectedSecrets.open({
    dir: scratchDir("move-from-view-"),
    custody: disposableCustody(),
    initialize: true,
    environment: hostEnv,
    now: () => now,
    authentication: {
      available: async () => true,
      confirm: async () => {
        sourcePrompts++;
        return true;
      },
    },
  });
  const enroll = async (devices: ApprovalDevice[]) => {
    const next = owner.proposeAuthority({ devices, rules: [] });
    if (!next) throw new Error("No enrollment proposal");
    const proof = await owner.confirmAuthority(
      next.digest,
      now + 10_000,
      "Change approval devices",
    );
    expect(await owner.saveAuthority(next.authority, proof)).toBe("stored");
  };
  await enroll([approver]);
  const prompts: string[] = [];
  let allow = true;
  const laptop = new MacApprover({
    host: () => ({
      custody,
      authentication: {
        available: async () => true,
        confirm: async (reason) => {
          prompts.push(reason);
          return allow;
        },
      },
    }),
    label: () => approver.label,
    home: () => "Studio",
    invoke: async () => {
      throw new Error("Unexpected request");
    },
  });
  const lock = { device: randomUUID(), key: makeLock().publicKey };
  const move = randomUUID();
  const seal = () => owner.sealForMove(move, (_files, _home, to) => to);
  const channel = "inf:devices:confirm-move";
  const ask = (answer: MoveWindow["ask"], active = () => true, from: string = paired) =>
    asAView(
      () =>
        owner.confirmMove(move, lock, "Move", {
          name: "Mac mini",
          window: {
            paired,
            active,
            ask: async (challenge) => {
              const [parsed] = parseInvokeRequest(channel, [challenge]);
              return invokeContract[channel].response.parse(await answer(parsed));
            },
          },
        }),
      { view: from, changes: [MOVE_FROM_A_VIEW] },
    );
  const press = (answer: MoveWindow["ask"], active?: () => boolean, from?: string) =>
    laptop.startingMove(lock.device, () => ask(answer, active, from));
  const sign = (challenge: MoveChallenge) => laptop.confirmMove(challenge, paired);
  const reject = async (result: Promise<string>, label: string) => {
    expect(await result, label).toBe("refused");
    expect(await seal(), label).toBe("unavailable");
  };
  await reject(ask(sign), "unsolicited prompt");
  await reject(
    laptop.startingMove(randomUUID(), () => ask(sign)),
    "different destination selected",
  );
  await reject(
    press(sign, () => false),
    "not controlling",
  );
  await reject(press(sign, undefined, randomUUID()), "another window pressed");
  expect(prompts).toEqual([]);
  allow = false;
  await reject(press(sign), "declined");
  allow = true;
  const confirmed = { ...lock };
  let replay: Awaited<ReturnType<typeof sign>> = null;
  expect(
    await press(async (challenge) => {
      lock.key = makeLock().publicKey;
      replay = await sign(challenge);
      expect(await sign(challenge)).toBeNull();
      return replay;
    }),
  ).toBe("confirmed");
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("Mac mini");
  expect(await seal()).toEqual(confirmed);
  lock.key = confirmed.key;
  expect(await seal()).toBe("unavailable");
  await reject(
    press(async () => replay),
    "spent reply on a new challenge",
  );
  const mutations: Record<string, (c: MoveChallenge) => MoveChallenge> = {
    home: (c) => ({ ...c, home: randomUUID() }),
    move: (c) => ({ ...c, move: randomUUID() }),
    destination: (c) => ({ ...c, to: randomUUID() }),
    name: (c) => ({ ...c, name: "Workstation" }),
    lock: (c) => ({ ...c, lock: c.lock.replace(/^./, c.lock.startsWith("0") ? "1" : "0") }),
    revision: (c) => ({ ...c, revision: c.revision + 1 }),
    generation: (c) => ({ ...c, generation: c.generation + 1 }),
    device: (c) => ({ ...c, device: randomUUID() }),
    nonce: (c) => ({ ...c, nonce: c.nonce.replace(/^./, c.nonce.startsWith("A") ? "B" : "A") }),
    expiry: (c) => ({ ...c, expires: c.expires + 1 }),
  };
  for (const [field, change] of Object.entries(mutations))
    await reject(
      press((c) => sign(change(c))),
      field,
    );
  await reject(
    press((c) => laptop.confirmMove(c, randomUUID())),
    "another paired device",
  );
  let active = true;
  await reject(
    press(
      async (c) => {
        const reply = await sign(c);
        active = false;
        return reply;
      },
      () => active,
    ),
    "lost control",
  );
  await reject(
    press(async (c) => {
      const reply = await sign(c);
      now = c.expires;
      return reply;
    }),
    "elapsed",
  );
  expect(sourcePrompts).toBe(1);
  expect(await press(sign)).toBe("confirmed");
  await enroll([]);
  expect(await seal()).toBe("unavailable");
  await reject(press(sign), "unenrolled");
  expect(sourcePrompts).toBe(2);
});
