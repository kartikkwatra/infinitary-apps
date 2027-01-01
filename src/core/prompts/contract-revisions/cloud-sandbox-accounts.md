# Cloud sandbox accounts are integrations, and a project only says cloud

The captain asked for cloud sandboxes at E2B, boat.dev and Agent37, then ruled that a provider is an integration connected once and used across projects, never a property of one project, and approved the design for it.

What the first mate is now told, each in its one home, an `app_change` line read through `app_state`:

- `integration-add` takes kind `cloud-sandboxes` with a `provider`, `e2b`, `boat` or `agent37`; its card opens that provider's form in Settings → Integrations, and the provider's key is always the captain's.
- `project-settings`' `runsIn` takes `cloud`, which names no provider, starts nothing until the captain presses Allow on the project's page, and takes no Claude, Antigravity or Cursor crewmate.
- `integration-settings`' `useOn` never stands for that Allow at a cloud sandbox provider.

The fixed context does not grow; the three lines grow by about 110 tokens together.

The altered served sentences, marked:

- Kept, widened: `integration-add`'s first sentence names `cloud-sandboxes` and its providers, and "at Slack's, X's or Discord's setup" now reads "at Slack's, X's, Discord's or the provider's setup".
- Kept, widened: "The sign-in and a bot's token are always theirs." now reads "The sign-in, a bot's token and a provider's key are always theirs."
- Kept, widened: `project-settings`' words on `runsIn` keep the container rules as they were and add `cloud`.
- Kept, widened: "… work tied to no project, your own included, reaches only one on All projects." now ends "; on a cloud sandbox provider, a project you add still waits for the captain's Allow."
