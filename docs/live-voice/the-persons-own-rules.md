# A call and the person's own rules

A spoken answer follows the person's runbooks and directions as a typed one does, the name they asked to be called included.
Two places make that so.

- **The first mate.**
  The note under a spoken message (`spokenOnACallNote`,
  `src/core/orchestrator/wakes.ts`) has it read a runbook's guide whose moment has come before it says anything,
  in the same command as its first lookup.
  Directions ride in every turn, but a runbook is one line until its guide is read, and a short spoken answer often needs no other tool call that would prompt the reading.
  An answer that needs no lookup starts later by the time that reading takes, about three seconds on Claude; one that looks something up anyway starts no later.
- **The voice.**
  Its instructions (`PREFERENCE_INSTRUCTIONS`,
  `src/core/prompts/liveVoiceCall.ts`) say that the person's preferences reach it only through results:
  when a result shows one, such as the name it calls them by, the voice keeps to it as it says that result and for the rest of the call.

The voice is never given the person's directions or runbooks.
They would reach the voice's provider, and the approval screen, which lists what is sent, does not name them.
So until a result shows a preference, such as in the hello at the start of a call, the voice may still say Captain to a person who asked for another name.

Call 17 of the call replay (`docs/live-voice.md`, "The call replay") holds this.
A result that calls the person by a name has it in the request's `name`, and `nameLost` lists each result said without it; a voice with any does not pass.
