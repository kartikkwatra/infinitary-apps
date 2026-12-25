import {
  SECRET_APPROVAL_CARD_WORDS,
  SECRETS_WORDS,
  type SecretDecisionNotKept,
  type SecretUseAnswer,
} from "@shared/secrets";
import {
  type CardAllowsWhere,
  offersLasting,
  type SecretAsk,
  secretStillWaiting,
} from "./approvalCard";
import type { Authority } from "./authority";
import { allowingKeys } from "./keptDecisions";
import type { ProtectedSecrets } from "./protected";
import { SECRET_REQUEST_LIFETIME_MS, type SecretRequests } from "./requests";

/**
 * A use card's answers (docs/secrets.md, "Saved decisions"): Only this time,
 * Allow for this task and Allow for 10 minutes confirm the person for this
 * use; Always allow confirms the use and sets every secret it names to
 * Always allowed together; Not now
 * refuses this use and saves nothing. Each re-checks that the use still waits
 * and offers the card again when no confirmation was accepted. Only the allows
 * `offers.where` can carry out are offered.
 */
export function answersForUse(context: {
  owner: { protected: ProtectedSecrets; requests: SecretRequests };
  request: string;
  pending: { digest: string; expires: number };
  refs: readonly string[];
  ask: SecretAsk & { operation: string; operations?: readonly string[] };
  now: () => number;
  say: (message: string) => void;
  reoffer: (message: string | undefined) => Promise<void>;
  /** `always` false while the administrator's policy turns Always allowed off. */
  offers: {
    where: CardAllowsWhere;
    short: boolean;
    forTask: boolean;
    always: boolean;
  };
}): { label: string; run: () => Promise<void>; kind: SecretUseAnswer }[] {
  const { owner, request, refs, ask } = context;
  const digest = context.pending.digest;
  // A task's waiting use has no end of its own, so each confirmation takes the
  // window the use gives it now, never the one it gave when the card went up.
  const expires = () => owner.requests.pending(request)?.expires ?? context.pending.expires;
  const words = SECRET_APPROVAL_CARD_WORDS;
  const waiting = async (): Promise<boolean> => {
    if (!owner.requests.pending(request)) {
      context.say(words.gone);
      return false;
    }
    if ((await owner.protected.status()) !== "available") {
      const message = words.locked;
      context.say(message);
      await context.reoffer(message);
      return false;
    }
    if (!(await owner.requests.recheck(request))) {
      context.say(
        owner.requests.status(request)?.state === "invalidated" ? words.changed : words.gone,
      );
      return false;
    }
    return true;
  };
  const stillWaiting = async () => {
    if (owner.requests.status(request)?.state === "waiting") {
      const message = await secretStillWaiting(owner.protected);
      if (message) context.say(message);
      await context.reoffer(message);
    }
  };
  const confirm = async (kind: "once" | "short" | "task") => {
    if (!(await waiting())) return;
    const proof =
      kind === "short"
        ? await owner.protected.confirmShortRead(request, digest, expires(), words.confirmRead)
        : kind === "task"
          ? await owner.protected.confirmTaskUse(request, digest, expires(), words.confirmTask)
          : await owner.protected.confirmUse(request, digest, expires(), words.confirmOnce);
    if (proof) await owner.requests.approve(request, proof);
    await stillWaiting();
  };
  const always = async () => {
    if (!(await waiting())) return;
    const authority = owner.protected.authority();
    if (!authority || !ask.operation) return;
    const metadata = await owner.protected.metadata();
    const proposal = owner.protected.proposeAuthority(allowingKeys(authority, refs, metadata));
    if (!proposal) return;
    const proofs = await owner.protected.confirmUseAndAuthority(
      { request, digest, expires: expires() },
      { digest: proposal.digest, expires: context.now() + SECRET_REQUEST_LIFETIME_MS },
      words.confirmAlways,
    );
    if (!proofs) {
      await stillWaiting();
      return;
    }
    // The run first: the setting meets this run, and a saved decision that
    // meets a waiting use ends it. Save once the run has begun, while the confirmation is fresh,
    // never after a long run has ended.
    await owner.requests.approve(request, proofs.use, "launched");
    if (owner.requests.status(request)?.state === "waiting") {
      await stillWaiting();
      return;
    }
    context.say(await saveDecision(owner.protected, proposal.authority, proofs.authority));
  };
  const deny = async () => {
    await owner.requests.deny(request);
  };
  const { where, short, forTask, always: offersAlways } = context.offers;
  const allow = (label: string, run: () => Promise<void>, kind: SecretUseAnswer) =>
    [{ label, run, kind }] as const;
  const lasting = offersLasting(where);
  // The footer draws the default last, so this reads Not now, the lasting
  // allow, Allow for this task, then Only this time (INF-7339's plan).
  return [
    ...(where === "nowhere" ? [] : allow(SECRETS_WORDS.once, () => confirm("once"), "allow-once")),
    { label: SECRETS_WORDS.deny, run: deny, kind: "deny" },
    ...(!lasting
      ? []
      : short
        ? allow(SECRETS_WORDS.short, () => confirm("short"), "allow-short")
        : offersAlways
          ? allow(SECRETS_WORDS.always, always, "allow-always")
          : []),
    // Phones can sign a task yes even when no computer can sign a lasting decision.
    ...(where !== "nowhere" && forTask
      ? allow(SECRETS_WORDS.task, () => confirm("task"), "allow-task")
      : []),
  ];
}

export const NOT_KEPT: Record<
  Exclude<Awaited<ReturnType<ProtectedSecrets["saveAuthority"]>>, "stored">,
  SecretDecisionNotKept
> = { invalid: "changed", locked: "locked", unavailable: "unavailable", refused: "late" };

/**
 * Saves Always allow's decision once its run has begun, and says how that went
 * (docs/secrets.md, "Saved decisions"). The run already has its secrets, so
 * no answer here may say that no access was granted. A write that throws has
 * an unknown outcome: the owner has retired itself so the next start
 * reconciles it, and this answers `unconfirmed` instead of letting the
 * rejection reach the click's catch-all, which would say storage never opened.
 */
export async function saveDecision(
  secrets: Pick<ProtectedSecrets, "saveAuthority">,
  authority: Authority,
  proof: unknown,
): Promise<string> {
  const words = SECRET_APPROVAL_CARD_WORDS;
  try {
    const saved = await secrets.saveAuthority(authority, proof);
    return saved === "stored" ? words.allowed : words.notKept(NOT_KEPT[saved]);
  } catch {
    return words.notKept("unconfirmed");
  }
}
