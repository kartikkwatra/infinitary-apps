# A crewmate held at the memory ceiling hears that the system may stop a program

On a Linux computer one run filled the memory every task's programs share, past the point where the system starts slowing them, with their swap full.
The system only slowed them: every task there was stuck for over an hour and no program was stopped.
The app looks for signs of failed slowing over a 30-second window. When it detects them it limits the task holding the most memory and can tighten the limit again.
The system may stop a program if it cannot free enough memory, so the held wake no longer says the system stops nothing. The window does not set a recovery time.

What a crewmate is now told:

- In the `crew-memory` wake for programs the system is slowing, "While they stay there the system slows them rather than stopping one, so they may seem stuck." is now "The system slows them first, so they may seem stuck, and stops one only if that does not free enough."

Home: the wake's words, `renderCrewMemory` in `src/core/orchestrator/jobWakes.ts`.
The first mate's prompt, tools and wakes are unchanged, so its fixed context does not grow.
