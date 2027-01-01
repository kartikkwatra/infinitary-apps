import type { SpokenCall } from "../calls.ts";
import { named, talk, work } from "../requests.ts";

/**
 * A person whose own runbook says what to be called, and when they ship: the
 * voice knows neither, so it keeps what its results give (INF-22225).
 */
export default {
  stack: [],
  requests: [
    talk("Good morning."),
    named(
      "How many tasks are open right now?",
      "Morning, Juniper. Three tasks are open, and none has started yet.",
      "Juniper",
    ),
    work(
      "Can we ship the leak warning today?",
      "Not today. We ship on Mondays and Thursdays, so the next ship day is Thursday.",
    ),
    talk("Thanks. That's all for now, talk to you later."),
  ],
} satisfies Omit<SpokenCall, "name">;
