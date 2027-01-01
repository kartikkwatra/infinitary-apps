# What each message fills, on the iPhone

The phone words a saved fact from a table of every message: its name, what it fills in the order its Apple format numbers them, and the fill whose count picks a plural's form.
`scripts/generate-messages.ts` writes it into `PhoneMessages.generated.swift` as one text, a line per message (`PhoneWords.messageFills`), which `PhoneWords` reads once.
The Android app reads the same lines from its `PhoneMessageFills.generated.tsv`.

It is never a dictionary literal.
Swift compiles a literal of the whole catalog as a single function, whose compile time and memory grow three to four times each time the catalog doubles.
As a literal of 10,971 messages it took one compiler process 22 GB, and the phone check's app build took 5 minutes on a healthy phone Mac and over 10 on one short of memory.

The phone chooser reads which messages a change to this file changed, its table included (`wordsReach` in `scripts/affected-phone.ts`).
