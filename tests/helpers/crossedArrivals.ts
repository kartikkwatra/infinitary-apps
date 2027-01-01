/**
 * Lets every step already started run to where it waits on the wire. Nothing
 * between two arrivals waits on a timer or the system, and a turn of the event
 * loop for each step would take these checks minutes.
 */
const settle = async (): Promise<void> => {
  for (let hop = 0; hop < 100; hop++) await Promise.resolve();
};

/**
 * Every order in which what a home and a computer that runs work say to each
 * other can arrive (docs/connection.md, "Pacing and liveness"): what the
 * computer sends arrives in the order it was sent, and so do the home's
 * orders, while an answer passes, or is passed by, any order and any other
 * answer. A real connection allows fewer orders than these.
 */
export class CrossedWire {
  private readonly toHome: (() => void)[] = [];
  private readonly orders: (() => void)[] = [];
  private readonly answers: (() => void)[] = [];

  /** The computer asks: `answer` runs as the home hears it, and `heard` as its answer arrives. */
  ask<T>(answer: () => T, heard: (answer: T) => void = () => {}): Promise<T> {
    return new Promise((resolve) => {
      this.toHome.push(() => {
        const said = answer();
        this.answers.push(() => {
          heard(said);
          resolve(said);
        });
      });
    });
  }

  /** The home orders: `carryOut` runs as the computer hears it, and what it answers goes home in its turn. */
  order<T>(carryOut: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.orders.push(() => {
        void carryOut().then((said) => this.toHome.push(() => resolve(said)), reject);
      });
    });
  }

  /** Something at the computer that ends in its own time, such as its engine opening a browser. */
  there(): Promise<void> {
    return new Promise((resolve) => this.answers.push(resolve));
  }

  /** What can arrive at the home now. */
  homeCanHear(): boolean {
    return this.toHome.length > 0;
  }

  homeHears(): void {
    this.toHome.shift()?.();
  }

  /** What can arrive at the computer now, each as the step that lets it arrive. */
  computerCanHear(): (() => void)[] {
    return [
      ...(this.orders.length ? [() => this.orders.shift()?.()] : []),
      ...this.answers.map((_, index) => () => this.answers.splice(index, 1)[0]?.()),
    ];
  }

  /** Lets everything arrive, orders first. */
  async drain(): Promise<void> {
    for (;;) {
      await settle();
      const [next] = this.homeCanHear() ? [() => this.homeHears()] : this.computerCanHear();
      if (!next) return;
      next();
    }
  }
}

/**
 * How many changes and asks cross in one check. An order can make the computer
 * ask again, so either is already several questions; two of both is 50,000
 * orders and more, which a check run on every change cannot hold.
 */
export const CROSSINGS = [
  { changes: 2, asks: 1 },
  { changes: 1, asks: 2 },
] as const;

export type Crossing = {
  wire: CrossedWire;
  /** The home's list or rules change, once for each entry, in order. */
  changes: readonly (() => void)[];
  /** The computer asks the home, once for each entry, in order. */
  asks: readonly (() => void)[];
  /** Runs after each step at the computer, and once more, `settled`, when nothing is left to arrive. */
  check(settled: boolean): void;
};

/**
 * Plays a crossing from its start once for every order its steps can come in,
 * and answers how many that was. A step at the home and one at the computer
 * that do not wait for each other come to the same whichever is first, so
 * only the order with the home's first is played.
 */
export async function everyArrival(begin: () => Promise<Crossing>): Promise<number> {
  let played = 0;
  const choices: { taken: number; of: number }[] = [];
  do {
    const { wire, changes, asks, check } = await begin();
    let changed = 0;
    let asked = 0;
    let atHome = true;
    let homeWaited = false;
    for (let depth = 0; ; depth++) {
      // After a step at the computer, the home's turn comes only for what that step sent it.
      const home: (() => void)[] = [];
      if (atHome && changed < changes.length) home.push(() => changes[changed++]?.());
      if (wire.homeCanHear() && (atHome || !homeWaited)) home.push(() => wire.homeHears());
      const computer = wire.computerCanHear();
      if (asked < asks.length) computer.push(() => asks[asked++]?.());
      const steps = [...home, ...computer];
      if (!steps.length) {
        // With steps left at the home, this order is one already played with them first.
        if (changed < changes.length || wire.homeCanHear()) break;
        check(true);
        played += 1;
        break;
      }
      const choice = choices[depth] ?? { taken: 0, of: steps.length };
      if (choice.of !== steps.length) throw new Error("The same steps came to another state.");
      choices[depth] = choice;
      homeWaited = wire.homeCanHear();
      steps[choice.taken]?.();
      atHome = choice.taken < home.length;
      await settle();
      if (!atHome) check(false);
    }
    await wire.drain();
    // The last step with a choice left takes its next one, and what followed it starts over.
    let last = choices.at(-1);
    while (last && last.taken + 1 === last.of) {
      choices.pop();
      last = choices.at(-1);
    }
    if (last) last.taken += 1;
  } while (choices.length);
  return played;
}
