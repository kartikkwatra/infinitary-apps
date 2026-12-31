# Sharing a panel or runbook

A person shares a panel or runbook of their own so anyone can add it from Infinitary.
Its files go to a public GitHub repository of the author's own.
A pull request lists it on the `registry` branch of Infinitary's public project, which reviews and merges it (`docs/public-ci.md`, "The registry").
Nothing leaves the computer before the person's click on one card that shows every file and the listing.
The app says share, listing and take back to people, never registry, plugin or extension.

## Where it starts

- Share in the ⋯ menu of a row of the person's own in Settings → Panels, or S on the focused row, and Share on a runbook under Yours in Settings → Runbooks (`src/renderer/src/settings/ShareItem.tsx`).
  A panel added from elsewhere, a runbook's panel, a built-in and the app's own panels have none.
  The row goes by where the panel's files are, never by a missing maker: a panel added from a folder that names no maker has no Share either.
- Share, Share new version and Take back in Settings → Community → Mine ("Mine"), in a window or a phone app.
- Asking the first mate, whose Share runbook guide starts the same task.

The press is `inf:settings:share`, which starts one task on this computer in no project (`startShare`, `src/core/listings/shareFromApp.ts`).
The task carries the marker `share:<kind>:<id>`, so another press while it is open, or while the first is still starting, answers with that task instead of a second.
A press may name what it asks (`ask`): `take-back` starts the task to take the item's listing back, and marks it `share-ask:take-back` as well; without one it shares the item.
A window onto another computer offers Share only when that computer's first mate lists the `share-listings` contract change (`ThisMac.sharesListings`).
With the Share runbook off, the row says to turn it on and nothing starts.

The built-in Share runbook (`resources/runbooks/share/`) holds every judgment.
Its `share-item` skill has the crewmate work on a copy, fix what is only missing, say in plain words what cannot be shared and offer a way on, ask on one card, and follow the listing until it is live.
A panel with a `server.ts` is one of those: added panels bring no code that runs in the background, and the skill offers a rework onto an integration.

## Mine

Settings → Community → Mine lists what `infinitary-share-axi list` does, each with how it stands (`inf:settings:listings:mine`, `src/core/listings/madeItems.ts`):

| It says | When | Buttons |
| --- | --- | --- |
| Not shared | No listing is theirs | Share |
| Being shared, or being taken back | The item's share task is open | None |
| Shared as version …, with how many times it was added once the totals were read | Their listing is in the list | Share new version, Take back |
| You took it back | They withdrew it | Share new version |
| Its files are gone | The registry withdrew it because its files are gone | Share new version |
| Withdrawn as harmful | The registry withdrew it, and takes no change from its author | None |
| Sign in to GitHub to see | Nobody is signed in to github.com, and an item of that kind and id is listed | Share |
| Not read yet | The public list was never read | Share |

A listing is the person's only when its kind, id and author match their item and their github.com sign-in, in any letter case (`ownListing`).
Another person's listing under the same id is never theirs, and a listing alone never says whose it is while nobody is signed in.
Being shared follows the task a button here or on a row started, by its marker; a share asked of the first mate in words shows once it is listed.
When that task closes, the window asks for the public list again.

## The command

`infinitary-share-axi` (`src/core/axi/shareCommands.ts`, `src/core/listings/shareCommand.ts`) goes to every task on this computer with a command process.

- `list` names the person's own panels and runbooks with their folders.
- `check --folder <path>` says what stops a share, without GitHub.
- `draft --folder <path> --name <name> --description <line> --license <id> [--repository <name>] [--public <word>]` checks the files and keeps the share for the click.
- `withdraw <id>` keeps taking a listing back for the click.
- `status [--id <id>]` says where a share stands and quotes the registry's comment inside an outside-data fence.
- `finish` goes on with a share that stopped partway.

Without a github.com sign-in, `draft`, `withdraw` and a `status` that asks GitHub answer with the card action that opens the sign-in.

## A panel's pictures

A panel, and each new version of one, is shared only with two pictures of itself, `preview-dark.png` and `preview-light.png`, which Community shows (`docs/personal-panels.md`, "A panel's picture").
A runbook needs none, and neither does taking a listing back.
The app draws both from answers the crewmate makes up, so no picture is a capture of the person's own data.

`capture_panel` with `folder` and `samples` makes them (`savePanelPreviews`, `src/core/listings/panelPreview.ts`):

1. It refuses the folder a panel runs from,
   a samples file that answers what the panel's manifest does not declare,
   and one holding a personal detail the app knows,
   a key,
   or an email outside the names set aside for examples.
2. It copies the folder into a scratch folder of the app's own and compiles it there with the installer's checks.
3. A hidden window draws the compiled panel once in each theme (`src/main/panelPreviewWindow.ts`, `src/renderer/src/panelPreview/`).
   The window has no preload, so nothing on its page can reach the app; its session, kept in memory, refuses every request but the page's own files; every drawing shares it, and it ends with the app.
   Each read, stored value and integration answers from the samples alone, and an ask they do not answer is named to the crewmate.
   Such a read or call is refused, as is every use of the network, and such a stored value reads as one never kept.
   Its language is English and its time zone UTC, so neither says anything of the person's.
4. Each picture is 640 pixels wide, two for each of the 320 the panel is drawn at, and 2,000 tall at most; a taller panel is cut at the bottom.
   A picture past 300 KB is saved in 256 colors, then cut at the bottom until it fits (`src/core/listings/previewPng.ts`).
   It holds pixels alone: no color profile, text or date.
5. Both are held to the registry's own check, then saved in the folder, or neither is.

The samples file is JSON: `reads` with each read's name and `answer`, `store` with a value for each key, and `integrations` with each call's `name`, `action` and `answer`.
The search for personal details reads what the crewmate made up: the stored keys and values, and each entry's `args` or `input` and its `answer`.
The names of reads, integrations and actions are the manifest's, so one of them may be a name the app holds as the captain's; the share check reads them there.
The keys inside an answer are searched, since a key can carry a real name, so a project called `tasks` stops a panel that answers `tasks.board`.
A read's `args`, or a call's `input`, keeps an entry to that exact ask.

On the first mate's computer, a task in no project has this side of `capture_panel`, and so does one on the person's own panels.
A panel that cannot be drawn, for its own code or where the app opens no window, is not shared: the crewmate's card says why.

## What stops a share

`checkShare` (`src/core/listings/shareCheck.ts`) refuses:

- whatever the registry refuses, by the registry's own code (`checkListing`, `src/core/plugins/listingCheck.ts`): keys, home-folder paths, a missing license and what the installer would refuse;
- more files than a review can read, by the registry's own limits (`scripts/registry/rules.mjs`);
- a panel, or a new version of one, that lacks `preview-dark.png` or `preview-light.png` at its top (`missingPreviews`, `scripts/registry/inside.mjs`);
  the refusal says how the crewmate draws them, and is named once the registry's own check passes, since only then is the folder known to be a panel;
- a `preview-dark.png` or `preview-light.png` the registry would refuse, by the registry's own check (`previewRefusals`, the same file);
- a picture the card cannot draw, or one that carries hidden details such as where it was taken (`src/core/listings/pictureDetails.ts`);
- the personal details the app holds,
  by the feedback guard's own list (`docs/feedback.md`,
  "The guard"),
  in a file,
  a file's name,
  the listing's words,
  the item's id or the repository's name,
  except the login the share goes under.

The registry's own check does not ask for the pictures (`docs/public-ci.md`, "The registry"), so a panel listed without them stays listed.

A word the person means to be public passes once named with `--public`, and the card lists it.
A key never passes, and no answer quotes one.

## What is kept

A draft copies the files into the task's own `share/` folder (`crewmateShareDir`, `src/core/paths.ts`) and commits them there with git, outside the working copy (`src/core/listings/shareTree.ts`).
The listing names that commit, so the bytes on the card, the bytes pushed and the bytes others add are one thing by git's own hash.
The commit's author is the GitHub login with its private commit address, at UTC, so it carries no name, email or time zone of the person's.
The kept write is a `ForgeWriteAsk` with `share` facts (`GithubGatewayService.keepShare`), and drafting only reads from GitHub.

A new item goes to a new public repository named after its id, at its top.
In a repository the author already has, its files go to a folder named after its id, and nothing else there changes.
A private repository is refused, never made public.
A repository whose top already is the item, as after a first share the review refused, keeps it there: the corrected files replace those.
Its manifest must be the app's own, under the author's login or with the runbook's id; another project's `manifest.json` never counts.
A new version keeps the listing's repository and folder, and takes a version number not yet listed.
Files that would add under another id there, as after the repository of a panel at its top was renamed, are refused, and the crewmate names the repository back on the person's yes.

## The card

The host draws the share under the crewmate's words (`shareStrip`, `src/core/listings/shareStrip.ts`), in this order:

- the account, and the repository and whether the click makes it;
- the listing's text, and the public copy of the project the pull request comes from;
- a panel's two pictures, side by side;
- every file whole, marked new, changed or unchanged, and the files a version leaves out;
- any words about the person that become public.

It reads each file from the kept copy and refuses the card when one no longer has the hash the share names.
The first time an account shares under a version of the Contributor License Agreement, the card carries the agreement's text and one required tick.
A click without that tick, or on an older draft than the card now shows, is refused before the card resolves (`CardActions.act`), and Not now needs none.
The host names the button "Share it publicly", or "Take it back".

## What the click does

`publishShare` (`src/core/listings/sharePublish.ts`) runs these steps in order, through the app's github.com sign-in:

1. refuse, before anything is sent, when the account, the agreement or the listing changed since the card;
2. make the author's repository, or read the one they have, and push the commit to its default branch;
3. fork the project into the author's account, its default branch only;
4. push one commit holding the listing to the fork's `listing/<id>` branch;
5. open the pull request into `registry`, or reword the author's own that still waits;
6. post the acceptance under it, once, in the exact words the agreement's check reads (`scripts/contributor-agreement.mjs`).

No step pushes over a branch that changed since the card: each push names the commit it expects there.

### Stopped partway

Each step first reads whether it already happened, so a share that stopped after the click is finished by running it again with the same files and no second click.
It ends with one repository, one fork, one pull request and one acceptance.
The crewmate hears that it stopped (`write-answered`) and runs `infinitary-share-axi finish`.
When the app quit in the middle,
or before the crewmate heard,
it is told once at the next start (`CardWriteAsks.tellCutPresses`,
and `tellCutShares` for a share taken before the click marked it untold).
A finish that fails, such as with no connection, leaves the share stopped, to be finished later.
A share whose account, repository or listing changed since its card needs a new draft and a new click.

## Taking a listing back

`withdraw` keeps the same listing marked withdrawn by its author, which goes through the same card and click with no files.
Copies people already added stay with them, and the author's repository stays as it is.

## Tests

Integration, with GitHub played by `tests/helpers/shareGitHub.ts`: real bare repositories on disk and the REST answers a share asks for.

- `src/core/listings/sharePublish.integration.test.ts`: the files and listing shown are what lands, judged by the registry's own rules.
  It also covers a repository's other files, a new version, sharing again after a refused review, taking back, and what is refused at the draft.
  Nothing is pushed while drafting, or once the listing, the repository or the agreement changed since the card.
- `src/core/listings/shareStopped.bounded.integration.test.ts`: every write of a first share stopped before and after it lands, once and twice in a row, then finished.
- `src/core/listings/sharePictures.bounded.integration.test.ts`:
  every mix of what may stand for each of a panel's two pictures,
  checked and drafted as a first share and as a new version,
  and a runbook and a take-back,
  which need none.
- `src/core/listings/shareCommand.integration.test.ts`: what stops a share, the card's strip, the click, following and finishing.

- `src/core/listings/panelPreview.integration.test.ts`: what a panel is drawn from, what is refused before it is drawn, and that both pictures are saved or neither.

Unit:

- `src/core/listings/previewPng.test.ts`: the picture's own colors, size and limits, and that it carries nothing but pixels.
- `src/core/orchestrator/shareClick.test.ts`: the button, the tick, a press on an older draft, and a share cut by a quit.
- `src/core/listings/shareFromApp.test.ts`: one task for an item, a take back, the runbook off, an item that is not theirs.
- `src/core/listings/madeItems.test.ts`: whose a listing is, over every mix of kind, id, author, sign-in and withdrawal, and what the open task was asked for.
- `src/core/axi/shareCommands.test.ts`: a slow draft's answer, read by the next command.

Journey: `tests/e2e/share-from-app.spec.ts` walks Share on a panel's and a runbook's row to the live notice, and Mine's states, Share and Take back.
The panel's walk draws its pictures in the real hidden window, while the panel's own data holds a private title no picture may show.
It also covers a window controlling another computer, asking the first mate, and no sign-in, and background code, a planted key and a panel that cannot be drawn, each stopped before any share card.
