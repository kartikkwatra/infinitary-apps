---
title: Moving from kunchenguid/firstmate
description: Bring your projects, queued tasks, standing preferences and secrets files from a kunchenguid/firstmate folder into Infinitary without changing that folder.
---

If you have been running projects with [kunchenguid/firstmate](https://github.com/kunchenguid/firstmate) in a terminal, Infinitary can move your setup over with two choices.
Your `kunchenguid/firstmate` folder is never changed, so it keeps working while you move and after you finish.

## How a move works

1. Press **Move my projects over** under the first-launch starters, press **Migrate a kunchenguid/firstmate setup** in Settings → **Projects** (or run its command of the same name), or ask your first mate directly and name the path to your `kunchenguid/firstmate` folder.
   On your first mate's computer, the buttons and command open the folder picker and draft the ask with that folder's path in the message box without sending it.
2. A crewmate reads that folder and any local second-mate homes without changing a file, then reports the projects it found.
3. Your first mate proposes those projects on Infinitary's own project setup card.
   Choose what to add and adjust any project's settings before confirming.
4. Once the projects are added, the crewmate shows one card for the rest: queued tasks per project, standing preferences rewritten as directions, secrets files by path and any work still in flight.
5. Choose **Bring these over** to file the kept tasks, save the kept directions and start a secrets move for each kept file.

If you did not name a folder, your first mate asks for its path in one line and never searches your disk for one.

## What comes over

- **Projects**: each registered project with a local clone becomes a project in Settings → **Projects**, with suggested delivery, merge and rigor settings based on its posture in `kunchenguid/firstmate`.
  A clean clone with a remote lands as a fresh clone in your projects folder; a project with no remote or with local-only changes is linked where it sits, with a note saying so.
- **Queued tasks**: queued items become planned tasks, keeping dependencies and notes, and items held for your decision become plan tasks that ask you on a card.
- **Standing preferences**: preferences from `data/captain.md` and second-mate scopes are offered one by one so you pick what becomes a standing direction.
  A preference that would let agents act without asking is never pre-selected.
- **Secrets files**: `.env` files are offered by path only and never opened during the move.
  Each file you tick starts its own task through [Secrets](/secrets/), where you choose which keys to keep without any agent seeing a value.

## What stays behind

- **Work in flight**: active tasks in `kunchenguid/firstmate` stay there by default so two systems never work the same branch or pull request at once.
  When a branch is already pushed with nothing missing, you can also choose to stop that agent yourself and let Infinitary take it over.
- **History and reports**: finished tasks, archives and past reports stay in your `kunchenguid/firstmate` folder.
- **Machinery with no counterpart**: watchers, session backends, worktree pools and away modes are replaced by Infinitary's own supervision, working copies and companion app.
- **Homes on other computers**: remote second-mate homes reached over SSH are named rather than read; add that computer in [Your other computers](/your-other-computers/) to move it too.

Retiring `kunchenguid/firstmate` or deleting its folder is always your own step once its work in flight has landed.

## What replaces your old commands

Infinitary does not run the commands of `kunchenguid/firstmate`.
Most have nothing left to do here, and for the rest you ask your first mate in plain words.
If you send one out of habit, your first mate tells you what to do instead.

| Old command | In Infinitary |
| --- | --- |
| `/bearings` | Open **Tasks** to see what is running, what waits for you and what comes next, or ask your first mate how things stand. |
| `/ahoy` | Not needed: your stack of cards already shows you one decision at a time. |
| `/afk` | Not needed: work goes on while you are away, and cards reach the [phone app](/iphone-and-ipad/). |
| `/quiet` | Not needed: only cards that need you reach you. |
| `/stow` | Not needed: your conversation and tasks are kept. To keep a preference, tell your first mate in plain words. |
| `/lavish-url` | Not needed: every [card](/cards-and-decisions/) is already the equivalent of a Lavish artifact. |
| `/updatefirstmate` | Not needed: Infinitary checks for its own updates, and Settings → **General** [shows them](/update-and-remove/). |

## Projects in an organization that limits apps

A GitHub organization can limit which apps open its private projects, and GitHub hides them from Infinitary until the organization approves it.
The move's card groups those projects by organization, so you are asked once for each organization, however many projects it holds.
There are two ways on:

- One of the organization's owners approves Infinitary on GitHub's page for it.
  A member can ask them to on the same page.
- You choose **Use GitHub CLI** in Settings → **Integrations**, on the computer where the projects run.

Until GitHub opens a project, its work stays in `kunchenguid/firstmate`, which keeps working.
See [An organization that blocks Infinitary](/projects/#an-organization-that-blocks-infinitary) for single sign-on and for a task that cannot start.

## Turning the runbook off

The **Moving from kunchenguid/firstmate** runbook starts on in Settings → **Runbooks**.
Turn it off there if you do not plan to move from `kunchenguid/firstmate`; see [Runbooks](/runbooks/).
