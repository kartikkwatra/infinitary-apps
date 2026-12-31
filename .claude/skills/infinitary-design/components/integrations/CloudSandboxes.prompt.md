An account at E2B, boat.dev or Agent37, whose cloud sandboxes run the tasks of any project that asks for them: one row of Settings → Integrations, connected once (`docs/integrations.md`, "Cloud sandboxes").

A project never names a provider: its page says Cloud sandbox and what that comes to (`components/devices/RunsOn.prompt.md`, "Cloud sandbox").
Everything about the account itself stands on its row, in the Connections box beside every other connection (`IntegrationRow.prompt.md`).

## Connecting one

The Connections foot has a line "Cloud sandboxes" over three chips of its own, "+ E2B", "+ boat.dev" and "+ Agent37".
Each keeps its plus until the provider's rules allow its logo, and stays after it is connected, since a person can have two accounts there.
A first mate's computer that runs Windows has no such line.

A chip opens a form in the foot's place, the same frame as Google's notice: the title "Connect E2B", "E2B API key" as a masked field, one line "Infinitary keeps the key in Secrets and sends it only to E2B.", then "Connect" filled and "Cancel".
Connect stays disabled until a key is typed.
A second account of the same provider first takes "Name for this account", with one line on why.
The key is tried before anything is kept; a refusal stands under the field, and the key stays typed.
The new row opens itself.

## The row

"E2B", "connected", then "2 running · 2 actions", with "paused" and the Use on tag where any row has them.
A refused key turns the row's words to "key refused" in `--danger`, and under it a line and a field take another key in place, with "Use this key" quiet beside it.
The account keeps its limit, its projects and its tasks.

Open, over the actions:

- "Monthly limit", "$3.10 used this month" under it and the amount in a field after a dollar sign, saved on Enter or on leaving the field; an amount that is not above 0 saves nothing and says so there;
- "Stops after", a select of 15, 30 or 60 minutes without work;
- "Running now", one line for each task running there, its key in mono and its title; nothing shows while none runs.

Two actions follow, "List active sandboxes" and "Read this month’s cost", both reads at "Asks you".
There is no action that makes, stops or deletes a sandbox: a task's start and close do that.

## The menu

Paused's detail is "No sandbox starts there until you resume it; running ones go on until they stop".
"Use first" follows Use on, on every cloud row but the first: new tasks try the accounts in the rows' order.
Remove, in danger, acts at once when no task has work there.
Otherwise it opens a question in place that names the tasks: "The work of SHOP-41 comes home from E2B first.
Then Infinitary deletes the sandboxes there and forgets the key.", with Remove in danger and the focus on Cancel.
When work could not come home, or the provider does not answer, the row stays and its error says which task's or why.
A pause, Use on or a full limit that keeps a stopped sandbox from starting is named with its way out, "Resume E2B, then remove it again."

## The yes

A provider connected later, or served to more projects by Use on, asks about the projects already in cloud sandboxes: under its row, "Storefront’s code goes to boat.dev, which charges your account there while a sandbox runs.", with "Allow" filled and "Not now".
It waits until the Use on picker is closed, and shows nothing when no such project is left.
A Use on the first mate changes never counts as that yes: the project's own page asks for it.
