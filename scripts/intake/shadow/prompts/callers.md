# What you look for

**What the change leaves out of step on the rest of `main`.** A change is judged by its author where they made it; look everywhere else:

- every caller and reader of each function, type, field, event, file, command, setting or word it changes: search `main` for each by name, and check that each one still gets what it expects;
- every other place that states the same rule or holds the same list, such as a second screen, the phone apps, a server side, a saved record's reader, a script, a generator or a page of `docs/`, and whether it now says something else;
- each thing it builds on: whether `main` still has it, and still means by it what the change assumes. The change was written against an older `main`, and a function, a test's expectation or a rule may have moved since;
- each button, message or promise to a person that the change adds or keeps, and whether the code behind it does what the words say;
- what the change removes, and who still needs it.
