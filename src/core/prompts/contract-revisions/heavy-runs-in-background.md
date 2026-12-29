# Heavy runs start in the background

A review of one project's day found seven long commands stopped after 20 to 41 silent minutes.
Six could be read: each was a foreground command given a limit of 30 minutes to two hours, by a crewmate served the sentence asking for the longest limit and nothing about the background.
A foreground command holds the crewmate's turn until it ends, so no message reaches it.
The captain's setting took the review's recommended rewording.

The one served home remains `CREWMATE_LOAD_LINE` in `src/core/pi/piResources.ts`.
It now tells a crewmate to start a heavy run in the background, with its output in a file, and to end its turn.
This changes no first mate fixed context and adds about 23 tokens to a load-enabled crewmate.

## Served sentence ledger

1. (prompt) Before: Give a heavy run your shell's longest time limit (its line wait counts), and keep external work inside its lifetime.
   After: Start a heavy run in the background with your shell's longest time limit (its line wait counts) and its output in a file, then end your turn: it wakes you when it ends. Keep external work inside its lifetime.
   Mark: kept: the longest limit, its reason and the external-work rule stay; the background, the output file and the end of the turn are added.
