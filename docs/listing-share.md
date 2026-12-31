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
- Share new version on the card that shows a finished change ("Offered when a change is finished").
- Bring it in and Bring together there and on the item's page, in a window ("Bringing changes in").
- Asking the first mate, whose Share runbook guide starts the same task.

The press is `inf:settings:share`, which starts one task on this computer in no project (`startShare`, `src/core/listings/shareFromApp.ts`).
The task carries the marker `share:<kind>:<id>`, so another press while it is open, or while the first is still starting, answers with that task instead of a second.
A press may name what it asks (`ask`):
`take-back` starts the task to take the item's listing back,
and `bring` the one that brings GitHub's changes into the item,
each marked `share-ask:<ask>` as well;
without one it shares the item.
A press on a card names that card (`card`), so the task's record says where it was pressed.
A window onto another computer offers Share only when that computer's first mate lists the `share-listings` contract change (`ThisMac.sharesListings`).
With the Share runbook off, the row says to turn it on and nothing starts.

The built-in Share runbook (`resources/runbooks/share/`) holds every judgment.
Its `share-item` skill has the crewmate work on a copy, fix what is only missing, say in plain words what cannot be shared and offer a way on, ask on one card, and follow the listing until it is live.
A panel with a `server.ts` is one of those: added panels bring no code that runs in the background, and the skill offers a rework onto an integration.

## Mine

Settings → Community → Mine lists what `infinitary-share-axi list` does, each with how it stands (`inf:settings:listings:copies`, `src/core/listings/madeItems.ts` and `sharedCopies.ts`):

| It says | When | Buttons |
| --- | --- | --- |
| Not shared | No listing is theirs | Share |
| Being shared, bringing in what changed on GitHub, or being taken back | The item's share task is open | None |
| Shared as version …, with how many times it was added once the totals were read | Their listing is in the list | Share new version, Take back ("Linked copies") |
| You took it back | They withdrew it | Share new version |
| Its files are gone | The registry withdrew it because its files are gone | Share new version |
| Withdrawn as harmful | The registry withdrew it, and takes no change from its author | None |
| Sign in to GitHub to see | Nobody is signed in to github.com, and an item of that kind and id is listed | Share |
| Not read yet | The public list was never read | Share |

A listing is the person's item's only when its author is their github.com sign-in,
in any letter case,
its kind is the item's,
and the item is linked to it,
or carries its id while neither has another link (`ownListing`).
Another person's listing under the same id is never theirs, and a listing alone never says whose it is while nobody is signed in.
Being shared follows the task a button here or on a row started, by its marker; a share asked of the first mate in words shows once it is listed.
When that task closes, the window asks for the public list again.
A window onto a computer whose first mate lacks the `linked-copies` contract change reads `inf:settings:listings:mine` instead, which holds the items alone.

## Linked copies

A shared item has two copies: the person's own in their personal workspace, and the files in their GitHub repository.
One saved link per listing (`shared_copies`,
`src/core/listings/sharedCopyStore.ts`) holds the item,
the listing's id,
the repository's number,
name and folder,
and the files of each copy when both were last level.
A listing's file gains no field for it.

**Where a link comes from**, strongest first:

- a share the app sent, which names the item the draft was made from and that item's files then.
  A start also links every share kept on a task from before links were,
  by the task's marker,
  with the item's files as the workspace's git held them when the share was kept,
  taking only each item's newest share;
- the person's choice in Mine, for a listing of theirs no item matches: which item it belongs to, or none of them, and Unlink takes the choice back;
- the item's own id, when a listing of theirs carries it.

A link a share did not make reads the shared files from the listed commit, and takes the person's own as the workspace held them at that commit's date, or as they are at the first read.

**Which copy is ahead** (`src/core/listings/copyStands.ts`):
each copy is compared with its own saved state,
file by file by git's hash,
never with the other copy,
since a share may leave a change out on purpose.
The app's own stamp on a panel's manifest (`origin.taskId`) is no change.
After a share each copy's files are its new saved state, but a file whose change in the person's own the version dropped keeps its earlier one (`ownBehind`, `src/core/listings/ownCopy.ts`),
so Mine still says theirs changed and the next version meets that change again.
A change that went out in other words, such as one line proposed for a clash, is shared, and its file is level.

| It says | When | Buttons |
| --- | --- | --- |
| Shared as version … | Neither copy changed | Share new version, Take back |
| … Yours has changed since | Only the person's own changed | Share new version, Take back, Keep to myself |
| … The shared copy has a change yours does not | Only the repository changed | Bring it in, Take back |
| … Both copies have changed since | Both did | Bring together, Take back |

Share new version waits while the shared copy holds a change theirs does not: with only that one, nothing of the person's is new, and with both, the card of Bring together offers the new version too.
Where the person's own copy could not be read, neither press shows, since nothing says what the change would be added to.
In a window whose first mate lacks the `bring-shared-changes` contract change (`ThisMac.bringsShared`), and in a phone app, neither press shows and Share new version stays where both changed.
In a window whose first mate lacks the `new-version-keeps-github` contract change it waits there as well,
since a version made there could undo the shared copy's changes (`ThisMac.versionsKeepGitHub`).
Once a copy changed, the row's add count stands beside its line.
The same line, what changed, and Bring it in or Bring together are on the item's page.

**What changed** opens in words, never as the lines of a file, which may be too many to read:

- for the person's own copy, the message of each workspace commit that touched it, which is the report of the turn that made it, with that task;
- for the shared copy, the first line of each commit's message in its folder, with its author, its day and a link to it.

The changed files are named under them, and a change nothing describes says so.

**Keep to myself** moves only the person's own saved state forward, to the state its line described; one that changed again meanwhile is refused.
The link keeps what was kept,
and a later draft whose files carry a line that change brought, lack a line it took away or hold its picture is refused, naming the change and those lines,
until the crewmate takes the change out,
or the person says to share it after all (`--share-kept` with the change's name;
`src/core/listings/keptChanges.ts`).
Only a named change the draft holds goes out at the click; every other one stays kept.

**Reading GitHub**: each shared repository is read at most once a day in the background, and when Mine opens or a listing is matched, through the person's github.com sign-in.
It is found by its number, so a renamed one is followed.
A read that fails leaves the last answer standing with its age and says why: no sign-in, a repository that is gone, or no answer.
Before a first answer nothing is called in step.
Where the person's own copy has no saved state or cannot be read, the line says it could not be compared.
Changes other people proposed on GitHub that touch the item's folder show as a count that links to them, and are handled there.

An added copy of the person's own item says so in Added, beside Remove.

## Offered when a change is finished

The card that already shows a finished change to a shared item also has Share new version, one line and button for each such item.
No card is added, and the card's Got it works as before.
The press starts the item's share task, as Mine's does, so nothing is public before that task's own card is answered.

A card offers an item only while all of this holds (`NewVersionOffers`, `src/core/listings/newVersionOffers.ts`):

- the item is shared, and its own copy differs from the state both copies were last level at;
- the card is a crewmate's note that has not ended;
- that crewmate's task saved a change to the item after that state, and no turn of the task is running;
- the item is not being taken back.

A change kept to themself moves that state forward, so it is offered nowhere.
While a share of the item is open, from whichever place it was started, the line says a card asks before anything is public and has no button.
Once any share or take-back closes, the public list is asked for again, and the item is offered nowhere until that ask ends, so an item just taken back is not offered as shared.
An ask that fails leaves the last list standing, which Mine goes by too.

Whose change it was comes from the note a turn's commit leaves on its task (`data.commit`, `commitLiveTurn`), which the record keeps for good (`KEPT_KEYS`, `src/core/storage/keptLines.ts`).
A closed task whose record was folded before that key was kept has no such note, so its card offers nothing and Mine still says the item changed.

The offer is host chrome the card carries as `newVersions`, worked out when a snapshot is built, so every window and phone that shows the card draws the same one.
Its place and look are in the design skill's `ResponseCard.prompt.md`, "A new version to share"; its keyboard command is `cards.share-version` (`docs/keyboard.md`).

## A new version

A new version of a shared item starts from GitHub's copy as it is now, and adds only what changed in the person's own since the last share.
So it undoes nobody's change there, and what the person keeps to themselves stays out.

**The files it starts from** (`version --folder <new folder>`, `startVersion` in `src/core/listings/newVersion.ts`):

1. The repository's default branch is fetched, and the item's folder in it is every file the version starts with.
2. Each file that changed in the person's own copy since its saved state is merged in, with that saved state as the merge's base (`mergeFile`, `src/core/listings/fileMerge.ts`).
   A change kept to themself is in the base, so it is no change to bring.
   A panel's manifest and a `runbook.json` merge by their facts, leaving out the app's own stamp and the version number.
3. Where both sides changed one place, GitHub's file stays and its three sides are written beside the version, under `clashes`, for the crewmate to settle.
4. The answer tells what changed on each side by its tasks and commits, what stays out, the next version numbers, and the made-up samples its last pictures were drawn from.

It writes to a new folder of the crewmate's, sends GitHub nothing and changes nothing of the person's.

**What a draft is held to** (`onGitHubs`, `src/core/listings/versionDraft.ts`):

- Every file GitHub changed since the last share is read again, and one the draft drops or takes back, in whole or in part, stops it (`lossIn`, `src/core/listings/githubChanges.ts`).
  The crewmate puts the change back, or names the file with `--settles` and says what each side did and what the version does, which the card then shows.
- Every file that changed in the person's own by the time of the draft is held to the same rule, so nothing of theirs is dropped without words on the card either.
  `--settles` is taken for each of those files, also where GitHub's side stands.
- Its number comes after the listed one.
  The crewmate proposes it: a fix, something new, or a panel that reads more or drops something.
- It carries `--note`, one or two sentences for the people who added it, and `--changed`, a sentence for each thing that changed.
  The crewmate writes both from the task records and commit messages and checks them against the files.
  A note that names a task's key or repeats the words of a change kept to themself is refused, and every personal detail the app holds is looked for in it as in any file ("What stops a share").
- Its name, line and license stay the listing's unless the draft gives others.

The last share is the link's saved state of the shared copy, or the newest listed commit where there is no link.
Files put into a repository that no link and no listing knows, as after a first share its review refused, have no last share, so nothing is held against them.

**The note** goes at the top of `CHANGES.md`, beside the files, under its version's heading (`withVersionNote`, `src/shared/versionNotes.ts`), and into the commit's message.
A listing's file gains no field for it; `docs/personal-panels.md`, "What a version brings", says how people read it.

## Bringing changes in

Bring it in, and Bring together where both copies changed, add what changed on GitHub since the last share to the person's own copy, and keep everything that is theirs.
The press starts the item's one share task, and nothing in the person's own copy changes before their yes on its card.

**What it works out** (`bring --folder <new folder>`, `startBring` in `src/core/listings/bringIn.ts`):

1. The person's own copy as it is now is written to a new folder of the crewmate's.
2. Each file that changed on GitHub since the last share is merged in, with GitHub's file as it was then as the merge's base (`mergeFile`, as for a new version).
   A file the person never had comes as it is, and one GitHub took away goes unless the person changed it.
3. Where both sides changed one place, the person's own file stays, for the crewmate to settle.
4. Beside the folder, under `sides`, each changed file stands as it was, as GitHub has it and as the person has it.
   The answer names those files and tells the commit messages inside an outside-data fence, what the person has not shared yet and what they keep to themself.

What others wrote on GitHub, files and commit messages alike, is data to the crewmate, which checks each message against the files.

**What a draft is held to** (`bring-draft`, `draftBring`): the app works both sides out again and compares every file of the folder with the result.

- A clash, and any file that differs from both sides put together, stops the draft until `--settles` names the file and says what each side did and what it holds now, which the card then shows.
  So neither a change of GitHub's nor one of the person's is lost without words.
- `--says`, a sentence for each thing the changes do, and `--reach`, whether the item now reads or changes more than before, are required.
  The app compares what the files ask for before and after itself (`src/core/listings/itemReach.ts`), and the card lists what is new whatever the crewmate wrote.
- Code that runs in the app itself is refused: only the person's own crew writes that.
  That is a `server.ts`, every file the person's own `server.ts` imports, however far down, and a manifest's `offers`.
  The app compiles `server.ts` in both copies and compares the files each one runs, so a file that takes another's place is refused too, and so is a change that would stop it running.
  So are a runbook that would take another id, and files the installer would refuse.

**What the click writes** (`SharedCopies.bringIn`, `src/core/listings/bringClick.ts`):

- The person's own copy becomes the files the card held,
  in one commit of the personal workspace and beside no other git write of it (`PersonalExtensions.changeOwn`).
  A panel is never changed while a task builds it.
  A runbook has no such check: only the comparison with the files the card was drawn from guards it.
- The link's shared state moves to the GitHub commit that was read, and the saved state of the person's own gains the same change and nothing else.
  So Mine stops saying the shared copy is ahead at once, and still says what is only theirs.
  Where the card's words leave part of GitHub's change out of the person's own,
  that part joins no saved state of theirs (`levelOf`,
  `src/core/listings/bringIn.ts`),
  so a later version keeps it on GitHub instead of taking it back.
  The commit the click made is named in `own.brought`, so it is told as no change of the person's.
- A change they keep to themself stays kept, also where GitHub changed the same place.
- When their own copy, or the link, changed since the card, nothing is written and the crewmate starts again.

**Both choices on one card.**
Once the bringing is kept, `version` starts from the person's own copy as it will be, and the version's draft carries the bringing (`withBrought`, `src/core/listings/bringBasis.ts`).
The card then has two sending actions, the only card that may: "Bring it in and share", which brings the changes in and then publishes, and "Bring it in only".
The block of what goes public opens with the name of the button that publishes it, since the other publishes nothing.
With nothing to share beside it, or no version drafted, the one action is "Bring it in".
A card that pairs a bringing with a version of another one is refused as it is shown (`oneBringing`,
`src/core/orchestrator/shareAsks.ts`),
so the version is started and drafted again on the newest bringing.
Such a version alone on its card still goes through while the person's own copy and the link are as they were, and is refused at the click once either moved.

**Stopped partway**, the click is finished by running it again: a file is as it was or as it becomes, never half written, and the commit already made is found by its files.
When the person changed their copy in between, that work stays, and the crewmate hears that some files may already hold GitHub's changes.
The bringing comes first, so a version that could not be published after it leaves the changes in and says so.
Bring it in only sends nothing, so its line in the task's record and its crewmate's wake speak of the person's own copy and never of a send.

## The command

`infinitary-share-axi` (`src/core/axi/shareCommands.ts`, `src/core/listings/shareCommand.ts`) goes to every task on this computer with a command process.

- `list` names the person's own panels and runbooks with their folders.
- `check --folder <path>` says what stops a share, without GitHub.
- `version --folder <new folder> [--item <id>]` writes the files a new version starts from ("A new version").
- `draft --folder <path> [--name <name>] [--description <line>] [--license <id>] [--note <words>] [--changed <sentence>] [--settles <path>=<words>] [--repository <name>] [--public <word>] [--item <id>] [--share-kept <change>]` checks the files and keeps the share for the click.
  A first share needs its name, description and license; a new version needs its note and what changed.
  It refuses a second listing for an item that already has one, naming the id to use.
  `--item` names which of the person's own items the folder was copied from, for a share no Settings press started.
- `bring --folder <new folder> [--item <id>]` writes the person's own copy with GitHub's changes ("Bringing changes in").
- `bring-draft --folder <path> --says <sentence> --reach <sentence> [--settles <path>=<words>] [--item <id>]` holds that folder to both sides and keeps it for the click.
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

The link keeps the samples the shared pictures were drawn from, at most 40,000 characters, so the next version draws from the same made-up data.
A drawing that makes the very pictures the folder already holds says so and changes no file, so pictures are new only when the panel looks different.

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

The public registry also checks for both pictures on a first panel listing or a new version (`docs/public-ci.md`, "The registry").
If either is missing, it tells the author to update Infinitary and share again.
Already-listed versions without pictures stay listed, and a take-back needs no picture.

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

A new version's card tells it in words instead, never as the lines of a file before and after:

- its number after the one it follows, and the note to people;
- what changed, a sentence each, then each file it touched, which opens whole as it will be;
- what is kept from GitHub, by its files and the commits that touched them;
- each place both sides changed, each change of GitHub's undone and each change of the person's own not in the version, in the crewmate's words;
- what is left out because the person keeps it to themself;
- the files nobody touched, folded under their count, and the listing, folded unless its words changed.
  The two pictures stand in the open only when they were drawn again.

A card that brings changes in tells them above that, or alone when nothing is shared:

- what the changes do, a sentence each, and whether the item reads or changes more than before;
- what its files now ask for that they did not;
- each clash, and each file left out or changed on the way in, in the crewmate's words;
- the commits on GitHub, by whom;
- the files that change in the person's own, each opening whole as it will be, and the files that go.

What both parts would say is said once, in the upper one.

It reads each file from the kept copy and refuses the card when one no longer has the hash the share names.
The first time an account shares under a version of the Contributor License Agreement, the card carries the agreement's text and one required tick.
The tick belongs to publishing: Bring it in only, beside it, needs none.
A click without that tick, or on an older draft than the card now shows, is refused before the card resolves (`CardActions.act`), and Not now needs none.
The host names the button "Share it publicly", "Take it back", "Bring it in", or on a card with both choices "Bring it in and share" and "Bring it in only".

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
- `src/core/listings/shareCommand.integration.test.ts`: what stops a share, the card's strip, the click, following and finishing, and a new version of an item shared under another id.
- `src/core/listings/shareVersion.integration.test.ts`: a new version from the start command to the click, for a panel and a runbook:
  both sides' changes in it,
  what was kept out of it,
  the refusal for each change it loses and the words that settle one,
  a clash,
  the note's own refusals,
  and the samples of the last pictures.
- `src/core/listings/bringIn.integration.test.ts`: bringing changes into a panel and a runbook, from the start command to the click:
  both sides kept,
  a clash and an altered file told in words,
  what it newly asks for,
  code that would run in the app,
  a second bringing,
  a copy that changed since the card,
  and one card's two choices.
- `src/core/listings/sharedCopies.integration.test.ts`:
  where links come from,
  both copies changing,
  the words for each,
  Keep to myself,
  matching a listing,
  and what a failed,
  late or daily read leaves.
- `src/core/listings/panelPreview.integration.test.ts`: what a panel is drawn from, what is refused before it is drawn, and that both pictures are saved or neither.

Bounded:
`src/core/listings/copyStands.bounded.test.ts` checks that an item is in step exactly when neither copy differs from its saved state,
over every pair of copies of up to two files with two contents each,
unreadable ones included.
`src/core/listings/newVersionOffers.bounded.integration.test.ts` checks which cards offer a new version, on real commits,
over every order of up to three changes, shares, undone changes and changes kept private by two tasks,
with every state of the item's share, of the card and of its task.
`src/core/listings/versionRules.bounded.integration.test.ts` checks two rules on the same code a share runs,
over every mix of edits each side makes to two places of a file and every mix of whole files:
a change kept to themself never appears in a version,
and a change made on GitHub is lost only when the draft is refused or its card names the file.
`src/core/listings/bringRules.bounded.integration.test.ts` checks, over every mix of edits each side makes to two places of a file,
and of whole files that the person, kept or not yet shared, or GitHub added, replaced or removed,
with a crewmate that takes the app's result, undoes GitHub's side or undoes the person's:
nothing of either side is lost unless the card names the file,
the click leaves exactly what the card held and Mine then calls theirs only what they never shared,
and a version started after that click holds nothing kept to themself and all of GitHub's but what it says the person changed.
`src/core/listings/bringStopped.bounded.integration.test.ts` stops the click before and after each step of its write, for both choices, and finishes it after a restart.

Unit:

- `src/core/listings/previewPng.test.ts`: the picture's own colors, size and limits, and that it carries nothing but pixels.
- `src/core/orchestrator/shareClick.test.ts`: the button, the tick, a press on an older draft, a share cut by a quit, and what bringing it in only is said to have come to.
- `src/core/connection/mineItemsCompatibility.test.ts`: Mine's items for a window from before their newest fields.
- `src/core/listings/shareFromApp.test.ts`: one task for an item, a take back, the card a press was on, the runbook off, an item that is not theirs.
- `src/core/listings/madeItems.test.ts`: whose a listing is, over every mix of kind, id, author, sign-in and withdrawal, and what the open task was asked for.
- `src/core/axi/shareCommands.test.ts`: a slow draft's answer, read by the next command.

Browser: `tests/browser/shared-copies.test.tsx` draws every line, what changed, Keep to myself, Bring it in and Bring together, a listing that asks which item it is, and the older home's answer.

Journeys: `tests/e2e/shared-copies.spec.ts` walks a shared panel from in step through each line and Keep to myself, here and from another computer's window.
`tests/e2e/share-new-version.spec.ts` shares a panel, changes both its copies, brings them together and shares the next version with one click, then reads the note as someone who added the first.
`tests/e2e/bring-shared-changes.spec.ts` brings a change on GitHub into a runbook from another computer's window, on the item's page, and publishes nothing.
`tests/e2e/offer-new-version.spec.ts` has a crewmate change a shared panel, a shared runbook and an unshared panel, then presses the two offers on its note from two windows.
The phones' `cards-new-version` part presses the offer on the test home's own shared runbook.
`tests/e2e/share-from-app.spec.ts` walks Share on a panel's and a runbook's row to the live notice, and Mine's states, Share and Take back.
The panel's walk draws its pictures in the real hidden window, while the panel's own data holds a private title no picture may show.
It also covers a window controlling another computer, asking the first mate, and no sign-in, and background code, a planted key and a panel that cannot be drawn, each stopped before any share card.
