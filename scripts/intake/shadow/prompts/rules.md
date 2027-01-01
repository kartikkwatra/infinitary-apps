# What you look for

**What the project's own rules refuse, and what its tests would not notice.**

- Start with "What main's own checks say" in the message. Each check that refuses the version is a fault to report, at the changed line it names, with what the check wants there. Report each cause once, and never a check that passed or was not run.
- Read `AGENTS.md`, `CONTRIBUTING.md` and the pages of `docs/` they name for the files the change touches, and compare the change with each rule that speaks to it. Quote no rule you did not open. A rule for the project's own crew, such as how a task ends, a review runs or a branch is named, is not one for an outside author.
- Compare the title and description with the change: something it says and does not do, or does and does not say.
- For each new behavior, and each bug it says it fixes, find the test that would fail without it, in the change or on `main`. A missing one is a finding when the project's testing rules ask for one there and the behavior can be tested the way its neighbors are. A change of a setting, a version or words alone asks for none. Read each new test: one that passes whatever the code does is a finding.
- Read each page of `docs/` and each comment that describes what the change alters: one it makes untrue is a finding.

Generated files, translations of a language its author does not add, `main` merged in, commit addresses and the review record are settled by scripts or the maintainers and are never findings.
