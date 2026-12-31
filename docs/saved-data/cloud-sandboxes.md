# Cloud sandboxes

The migration `src/core/storage/migration-steps/cloud-sandboxes.ts` adds three tables (`docs/worker-environments.md`, "Cloud sandboxes"):

- `cloud_connections`:
  each account a person connected at a provider,
  with its name where they gave one,
  the reference of the entry in Secrets that holds its key,
  never the key,
  whether the provider turned that key down,
  its place in the order,
  its monthly limit in US dollars and its lease in minutes.
- `cloud_yes`: the projects whose code may go to each account, and when the person said so.
  A project with no row has no yes.
- `cloud_spending`:
  one row for each stretch of time a machine was given,
  with its account,
  its price for an hour and the most it can cost once stopped,
  both in millionths of a dollar,
  the month it began in,
  and whether the provider has let the machine go since.

`CloudConnectionStore` alone writes the first two and `CloudSpendingStore` the third, and no published view reads them.
All three are empty on every existing install, so nothing there changes.
Removing an account takes its rows from all three.
An account at a provider only a newer build knows is kept: it takes no task, and its key's entry is not forgotten.
An account's name, Use on, pause and rules are the integrations' own, by its id (`docs/integrations.md`, "The record").

`environment.json` of a task at a provider has `connection`,
the account its machine is in,
and `home` from when the files and commits a reading carries are on the computer until a command runs in it again (`left-cloud-sandboxes.md`).
The driver keeps its record of each id, and an SSH key of its own for boat.dev and Agent37, in the app's `environments` folder.
The machines themselves are at the provider, and end by their lease whatever becomes of this data.

An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping the three tables and the migration's history row undoes it, and a key's entry is then named by nothing, as any left entry is (`docs/secrets.md`, "App sign-ins").
The format revision therefore stays at 1.
