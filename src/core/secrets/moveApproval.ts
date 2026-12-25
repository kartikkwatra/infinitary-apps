import type { MoveChallenge } from "@shared/homeMove";
import { WINDOW_ANSWER_WAIT_MS } from "@shared/windowAsks";
import { type DecisionFields, RemoteApprovals } from "./approvals";
import type { Authority } from "./authority";
import type { MoveSeal } from "./carriedApprovers";
import { canonical, sha256 } from "./custody";

/** The paired window that pressed Move now, not a device named by the caller. */
export type MoveWindow = {
  paired: string;
  active: () => boolean;
  ask: (challenge: MoveChallenge) => Promise<unknown>;
};

function subject(
  move: string,
  paired: string,
  destination: Pick<MoveChallenge, "to" | "name" | "lock" | "revision">,
) {
  return { request: `move:${move}`, digest: sha256(canonical({ paired, ...destination })) };
}

/** The window reconstructs the subject from typed facts, never signing an arbitrary request or digest. */
export function moveDecision(challenge: MoveChallenge, paired: string): DecisionFields {
  const { home, device, generation, move, nonce, expires, ...destination } = challenge;
  return {
    home,
    device,
    generation,
    nonce,
    expires,
    ...subject(move, paired, destination),
  };
}

/** One challenge per press, independent of approvals for individual uses or authority changes. */
export async function approveMove(
  window: MoveWindow,
  authority: () => Authority,
  now: () => number,
  move: string,
  lock: Parameters<MoveSeal<unknown>>[2],
  name: string,
): Promise<number | undefined> {
  const before = authority();
  const signer = before.devices.find((d) => d.paired === window.paired);
  if (!signer || !window.active()) return undefined;
  const remote = new RemoteApprovals(now);
  const destination = {
    to: lock.device,
    name,
    lock: sha256(canonical(lock)),
    revision: before.revision,
  };
  const { request, digest } = subject(move, window.paired, destination);
  // The connection releases its hold on this answer at the same deadline.
  const challenge = remote.challenge(request, digest, now() + WINDOW_ANSWER_WAIT_MS);
  if (!challenge) return undefined;
  const proof = await window.ask({
    ...destination,
    ...challenge,
    move,
    home: before.home,
    device: signer.device,
    generation: signer.generation,
  });
  const current = authority();
  if (!window.active() || current.home !== before.home || current.revision !== before.revision)
    return undefined;
  const devices = current.devices.filter(
    (d) => d.paired === window.paired && d.device === signer.device,
  );
  return remote.consume(proof, { home: current.home, request, digest, devices })
    ? current.revision
    : undefined;
}
