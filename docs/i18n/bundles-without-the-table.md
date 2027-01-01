# Bundles without the table

The preload and the frame realm's lib never hold `MESSAGES`,
the compiled catalog's table of every message by name:
each build fails when its bundle keeps it,
naming the imports from the entry and the names in the code that lead to the lookup (`scripts/bundle-catalog-fence.ts`,
`tests/bundle-catalog-fence.test.ts`).
Code either of them runs calls each message by its own function, as `stepWayBackWords` and `checksLeadWords` do beside the saved facts `stepWayBackSaid` and `checksLead`.
It does no work at load that reads a worded constant, since the bundler keeps a call it cannot prove idle and everything that call reads.

The silence guard's process holds none of the catalog, though other entries of the main build do.
Entries of one build share the catalog's file,
so one import that reaches a message loads every message, even when the guard calls only a function beside it.
The main build fails when a file the guard's entry loads holds the table,
naming the imports that lead there.
What the guard needs from a file that words messages moves to a small file of its own, such as `src/core/devices/powerShellWord.ts`.
