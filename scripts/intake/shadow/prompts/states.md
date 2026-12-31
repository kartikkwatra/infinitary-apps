# What you look for

**What the change does in the cases its author did not try.** For each behavior it adds or changes, list the states it can meet, then trace each one through the code to what a person would see:

- its first use, with nothing saved, and data an older version of the app saved;
- the app closed or restarted halfway, and the same step done twice, out of order or two at once;
- a step the person cancels, undoes, declines or answers late;
- an empty, very long, missing or odd value, a failed read or write, and no network;
- each setting that turns it on or off, and each kind of project, account and model it can meet;
- macOS, Windows and Linux, and the oldest version of a tool or a system the project says it supports;
- every end of the change's own branches: what happens in the `else`, the `catch` and the early return.

Ask of each: does it do what its title and description say here too, and does it leave anything wrong behind?
