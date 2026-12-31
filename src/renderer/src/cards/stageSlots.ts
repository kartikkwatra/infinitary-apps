/**
 * Which stack entries the stage keeps mounted, and as what (FI3-596's
 * approved rendering; docs/renderer.md, "Replacement presentation"):
 *
 * - `shown`: the selected entry, in flow. It appears once it is ready.
 * - `outgoing`: the drawing the captain was looking at, kept inert while the
 *   shown entry gets ready and through the crossfade, then retired.
 * - `warm`: the entry a close would bring up (`dismissalSuccessor`),
 *   prepared invisibly while the captain reads and promoted in place.
 *
 * The ordinary pair is an outgoing drawing or prepared successor plus the
 * selected entry. An owner may additionally retain one populated document
 * (`parked`) during its visit. It stays inert and hidden, in birth order:
 * moving an iframe in the DOM reloads its document. Releasing the owner
 * drops that document. A card pressed away parks the same way (`waiting`)
 * until its press is settled, so a refusal reaches the body that asked and
 * brings back that same document; only the newest few do (`WAITING_LIMIT`).
 * Other destinations retain their existing lifetime.
 * Pure: the stage calls it on every render and keeps what it returns.
 */

export type SlotRole = "shown" | "warm" | "outgoing" | "parked";

/** One mounted entry: the stack entry's id and the key its mount is born under. */
export type Slot = { id: string; key: string };

export type StageSlots<V> = {
  /** The selected entry. */
  shown: Slot | null;
  /** The shown entry is on screen: it was ready, or its hold expired. */
  revealed: boolean;
  /** The retained drawing, and the view it was last shown with. */
  outgoing: (Slot & { view: V }) | null;
  /** The prepared successor. */
  warm: Slot | null;
  /** A populated document retained only while its owner remains selected. */
  parked: (Slot & { view: V }) | null;
  retain: string | null;
  /** The documents of the pressed cards that left the screen last (`WAITING_LIMIT`), each until its press is settled. */
  waiting: readonly (Slot & { view: V })[];
  /** The entries whose document is not dropped as it leaves (`Presses`). */
  kept: readonly string[];
  /** Birth order of every mounted slot, by key. */
  order: Readonly<Record<string, number>>;
  next: number;
};

/** What the stage knows of the presses that take cards away. */
export type Presses = {
  /** The cards with such a press under way. */
  under: readonly string[];
  /** The entries in the stack now: a refused card stands there again, perhaps behind another. */
  stack: readonly string[];
};
/**
 * The most pressed cards' documents kept unseen: the newest. With the shown,
 * leaving, prepared and parked documents they stay under the count of scripted
 * bodies the app serves (`CARD_MOUNT_CAP`), past which the next card's body
 * could not open. An older one refused is born afresh and still says why.
 */
const WAITING_LIMIT = 2;
const NO_PRESSES: Presses = { under: [], stack: [] };

export function emptySlots<V>(): StageSlots<V> {
  return {
    shown: null,
    revealed: false,
    outgoing: null,
    warm: null,
    parked: null,
    retain: null,
    waiting: [],
    kept: [],
    order: {},
    next: 0,
  };
}

/**
 * The slots for this render: `shown` is the selected entry's id, `warm`
 * the successor the stage would prepare (already filtered for what may be
 * prepared), `lastView` the view the previously shown entry was drawn with.
 * Returns the same object when nothing changed.
 *
 * A new selection keeps on screen whatever the captain can see: the
 * previous entry when it had appeared, else the drawing already held. An
 * entry that never appeared is dropped, so rapid paging never queues. With
 * nothing on screen to hold, the new entry appears at once, unless it
 * `waits`: an entry whose first drawing is not its final one (a task record,
 * whose facts and body arrive in turn) stays unseen until it is ready, or
 * its hold ends, so it appears once at the size it keeps.
 */
export function selectSlots<V>(
  state: StageSlots<V>,
  shown: string | null,
  warm: string | null,
  lastView: V | undefined,
  waits = false,
  retain: string | null = null,
  presses: Presses = NO_PRESSES,
): StageSlots<V> {
  state = keepPressed(state, presses);
  if (state.retain !== retain) {
    state = { ...state, retain, parked: state.parked?.id === retain ? state.parked : null };
  }
  let next: StageSlots<V> = state;
  if (shown !== (state.shown?.id ?? null)) {
    if (!state.revealed && state.outgoing?.id === shown) {
      // Back to the drawing still held, before anything replaced it on
      // screen: it is shown again as it is.
      const { view: _view, ...held } = state.outgoing;
      next = { ...state, shown: held, outgoing: null, revealed: true };
    } else {
      next = select(state, shown, lastView, waits);
    }
  }
  next = releaseShown(next, presses);
  // A card waiting on its press is mounted already, and that document is the one to show.
  const prepared =
    next.outgoing === null &&
    warm !== null &&
    warm !== shown &&
    !next.waiting.some((slot) => slot.id === warm)
      ? warm
      : null;
  if (prepared !== (next.warm?.id ?? null)) {
    next =
      prepared === null
        ? { ...next, warm: null }
        : { ...next, warm: { id: prepared, key: `${prepared}#${next.next}` }, next: next.next + 1 };
  }
  return withOrder(next);
}

/** Keeps what was on the stage at a press until the press is done; one not done keeps it until it is shown again. */
function keepPressed<V>(state: StageSlots<V>, { under, stack }: Presses): StageSlots<V> {
  const onStage = [state.shown?.id, state.outgoing?.id].filter(
    (id): id is string => id !== undefined && under.includes(id),
  );
  const kept = [...new Set([...state.kept, ...onStage])].filter(
    (id) => under.includes(id) || stack.includes(id),
  );
  if (kept.length === state.kept.length && kept.every((id, at) => id === state.kept[at]))
    return state;
  return { ...state, kept, waiting: state.waiting.filter((slot) => kept.includes(slot.id)) };
}

/** A card back on the stage with no press under way leaves like any other from then on. */
function releaseShown<V>(state: StageSlots<V>, { under }: Presses): StageSlots<V> {
  const id = state.shown?.id;
  if (id === undefined || !state.kept.includes(id) || under.includes(id)) return state;
  return { ...state, kept: state.kept.filter((one) => one !== id) };
}

/** The waiting documents once `slot` has left the screen. */
const waitingWith = <V>(
  state: StageSlots<V>,
  slot: (Slot & { view: V }) | null,
): StageSlots<V>["waiting"] =>
  slot && state.kept.includes(slot.id)
    ? [...state.waiting, slot].slice(-WAITING_LIMIT)
    : state.waiting;

/** A new selection, holding whatever the captain sees now. */
function select<V>(
  state: StageSlots<V>,
  shown: string | null,
  lastView: V | undefined,
  waits: boolean,
): StageSlots<V> {
  const reusable =
    state.parked?.id === shown
      ? state.parked
      : state.outgoing?.id === shown && (shown === state.retain || state.kept.includes(shown))
        ? state.outgoing
        : (state.waiting.find((slot) => slot.id === shown) ?? null);
  const previous = state.shown;
  const outgoing =
    state.revealed && previous !== null && lastView !== undefined
      ? { ...previous, view: lastView }
      : state.outgoing;
  let born = state.next;
  // The prepared successor keeps its document; anything else is born now,
  // even an entry whose own drawing is still fading out.
  const selected =
    shown === null
      ? null
      : reusable
        ? { id: reusable.id, key: reusable.key }
        : state.warm?.id === shown
          ? state.warm
          : { id: shown, key: `${shown}#${born++}` };
  return {
    ...state,
    shown: selected,
    outgoing,
    parked:
      state.parked?.id === shown
        ? null
        : state.outgoing?.id === state.retain && state.outgoing !== outgoing && !reusable
          ? state.outgoing
          : state.parked,
    waiting: (state.outgoing !== outgoing && state.outgoing?.id !== shown
      ? waitingWith(state, state.outgoing)
      : state.waiting
    ).filter((slot) => slot.id !== shown),
    revealed: outgoing === null && !(waits && selected !== null),
    warm: state.warm?.id === shown ? null : state.warm,
    next: born,
  };
}

/** The shown entry is ready: it appears, and the outgoing drawing starts to leave. */
export function revealSlot<V>(state: StageSlots<V>, key: string): StageSlots<V> {
  if (state.shown?.key !== key || state.revealed) return state;
  return { ...state, revealed: true };
}

/** The outgoing drawing has faded out: it leaves the stage. */
export function retireSlot<V>(state: StageSlots<V>, key: string): StageSlots<V> {
  if (state.outgoing?.key !== key) return state;
  return withOrder({
    ...state,
    parked: state.outgoing.id === state.retain ? state.outgoing : state.parked,
    waiting: waitingWith(state, state.outgoing),
    outgoing: null,
  });
}

/**
 * The shown entry never became ready inside its hold: it appears as it is,
 * and the drawing it replaces leaves at once. Never counted as ready.
 */
export function expireSlot<V>(state: StageSlots<V>, key: string): StageSlots<V> {
  if (state.shown?.key !== key || state.revealed) return state;
  return withOrder({
    ...state,
    revealed: true,
    waiting: waitingWith(state, state.outgoing),
    outgoing: null,
  });
}

export function slotRoles<V>(state: StageSlots<V>): (Slot & { role: SlotRole })[] {
  const roles: (Slot & { role: SlotRole })[] = [];
  if (state.parked) roles.push({ id: state.parked.id, key: state.parked.key, role: "parked" });
  for (const { id, key } of state.waiting) roles.push({ id, key, role: "parked" });
  if (state.outgoing)
    roles.push({ id: state.outgoing.id, key: state.outgoing.key, role: "outgoing" });
  if (state.shown) roles.push({ ...state.shown, role: "shown" });
  if (state.warm) roles.push({ ...state.warm, role: "warm" });
  return roles.sort((a, b) => (state.order[a.key] ?? 0) - (state.order[b.key] ?? 0));
}

/** Keeps birth order for the mounted keys only; a new key is born last. */
function withOrder<V>(state: StageSlots<V>): StageSlots<V> {
  const keys = [
    state.parked?.key,
    ...state.waiting.map((slot) => slot.key),
    state.outgoing?.key,
    state.shown?.key,
    state.warm?.key,
  ].filter((key): key is string => key !== undefined);
  const known = Object.keys(state.order);
  const same = known.length === keys.length && keys.every((key) => state.order[key] !== undefined);
  if (same) return state;
  let next = state.next;
  const order: Record<string, number> = {};
  for (const key of keys) order[key] = state.order[key] ?? next++;
  return { ...state, order, next };
}

/** Only an in-stack outgoing drawing can hold the pager's unread reference. */
export function heldPagerIndex(revealed: boolean, outgoingIndex: number): number | null {
  return !revealed && outgoingIndex >= 0 ? outgoingIndex : null;
}
