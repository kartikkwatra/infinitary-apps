import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * A crewmate whose own shell command holds 100 MiB outside the heavy-run line
 * (INF-24056): a commission carrying this phrase runs it once, writing the
 * command's process number to `pidFile`, and answers in words from then on. One
 * that also carries `MEMORY_COMMAND_PLACE` is placed on that computer.
 */
export const MEMORY_COMMAND_MARKER = "pack the harbour charts";
export const MEMORY_COMMAND_PLACE = "on Studio Mac";
export const MEMORY_COMMAND_MIB = 100;

export const memoryCommand = (pidFile: string): Scenario => {
  let ran = false;
  return () =>
    ({ isFirstmate, wantsStream, body, latestUserTail, hasToolResults }) => {
      if (!wantsStream || !body.includes(MEMORY_COMMAND_MARKER)) return undefined;
      if (isFirstmate) {
        const { user } = sinceLastUser(body);
        if (hasToolResults || !user.includes(MEMORY_COMMAND_PLACE) || ran) return undefined;
        const words = `${MEMORY_COMMAND_MARKER} ${MEMORY_COMMAND_PLACE}`;
        if (!latestUserTail.includes(words)) return undefined;
        return {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: MEMORY_COMMAND_MARKER,
                goal: "The harbour charts are packed.",
                user_words: words,
                shape: { runs_on_ask: "Studio Mac" },
                leave_merging_to_project: true,
              },
            },
          ],
        };
      }
      if (ran) return { text: "The charts wait for a smaller way to pack them." };
      ran = true;
      const holds = `$n = shift; $x = "x" x ($n << 20); sleep 300;`;
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `echo $$ > '${pidFile}'; exec /usr/bin/perl -e '${holds}' ${MEMORY_COMMAND_MIB}`,
              description: "Pack the charts",
            },
          },
        ],
      };
    };
};
