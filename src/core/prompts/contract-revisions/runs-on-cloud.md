# Runs on takes a cloud sandbox, for a project and for one task

The captain asked whether moving tasks to a cloud sandbox should not "simply extend the 'which computer to run this task'", and approved the plan that does: a cloud sandbox is one more place Runs on names, and Runs in keeps only places on a computer.

What the first mate is now told, each in its one home:

- `update_task`'s `runs_on` takes `cloud`, only on the captain's words for that task; `spawn_crewmate`'s `runs_on_ask` follows it.
- The task-settings guide says that the app's own card asks for a project's Allow, that a cloud task waits and says why instead of running on a computer, which models never work there, and that a started task never moves into one.
- `project-runs-on`, an `app_change` line read through `app_state`, takes `cloud` and says that a card asks before a project's code first goes to an account.
- `project-settings`' `runsIn` no longer takes it.
- The wake for a task that waits for its named model has words of its own for a task in the cloud: the model does not work there, and the captain chooses another model or a computer.
- `update_task`'s refusal of `runs_on` for a review says that one whose builder is in a cloud sandbox takes `this-mac` alone, where the builder's work comes home; that wake says the same.

The fixed context grows by about 10 tokens, in `runs_on`'s description; the guide and the two lines grow by about 150 together.

The altered served sentences, marked:

- Kept, widened: "Before start, for task and parts: computer name/id, this-mac, automatic, or project to reset." names `cloud` before `project`.
- Kept, widened: "Name a computer only when the captain names one for this task or crew reports a need" now says "Name a computer or cloud".
- Kept, widened: `runs_on`'s guide line keeps how Automatic compares and adds the words on `cloud`.
- Kept, widened: "While that computer is out of reach its tasks wait and never run here instead." now covers a cloud sandbox that cannot take them, and says "elsewhere".
- Moved: `runsIn`'s words on `cloud`, "gives each task a cloud sandbox at a provider connected in Settings → Integrations, never one you name here" and "takes no Antigravity crewmate", to `project-runs-on`.
- Dropped: "starts nothing until the captain presses Allow on the project's page", since a card now asks when a task waits for it.
