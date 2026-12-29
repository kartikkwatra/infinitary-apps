/**
 * Runs asynchronous code in every order its steps can take. Each step of the
 * code under test waits at `step`, and one waiting step is let through at a
 * time, so an order is a list of choices and every list is tried.
 */

/** Where an actor's code waits its turn. */
export type Step = (actor: string) => Promise<void>;

type Waiting = { actor: string; go: () => void };

export type OrderBound = {
  /** The most times the turn may pass from an actor that could still go on. */
  switches: number;
};

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * `run` starts the actors, given a fresh `step`, and resolves when they have
 * all ended. It checks its own rule and throws where the rule breaks.
 * Answers how many orders ran.
 */
export async function everyOrder(
  { switches }: OrderBound,
  run: (step: Step) => Promise<void>,
): Promise<number> {
  let orders = 0;
  const prefixes: string[][] = [[]];
  for (let prefix = prefixes.pop(); prefix; prefix = prefixes.pop()) {
    orders++;
    const waiting: Waiting[] = [];
    const taken: string[] = [];
    let used = 0;
    let ended = false;
    const running = run((actor) => new Promise((go) => void waiting.push({ actor, go }))).finally(
      () => {
        ended = true;
      },
    );
    // Its failure is thrown below, after the loop that lets it go on.
    running.catch(() => {});
    for (;;) {
      await settle();
      if (ended) break;
      const last = taken.at(-1);
      const actors = [...new Set(waiting.map(({ actor }) => actor))];
      if (actors.length === 0) continue;
      const planned = prefix[taken.length];
      const stay = last !== undefined && actors.includes(last) ? last : actors[0];
      const chosen = planned ?? (stay as string);
      if (planned === undefined) {
        const costs = last !== undefined && actors.includes(last) ? 1 : 0;
        for (const other of actors) {
          if (other !== chosen && used + costs <= switches) prefixes.push([...taken, other]);
        }
      }
      if (last !== undefined && chosen !== last && actors.includes(last)) used++;
      taken.push(chosen);
      const at = waiting.findIndex(({ actor }) => actor === chosen);
      (waiting.splice(at, 1)[0] as Waiting).go();
    }
    try {
      await running;
    } catch (error) {
      throw new Error(`in the order ${taken.join(" ")}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
  return orders;
}
