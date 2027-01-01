# Off a cloud sandbox

A started task in a cloud sandbox moves to the first mate's computer and nowhere else,
since its conversation already runs there and only its commands were away ([Worker environments](../worker-environments.md#cloud-sandboxes)).
From there it can move on as any task can.
None moves into a sandbox once it started.

It waits for the same safe pause.
Then `ComputerMoves.leaveSandbox` goes in this order:

1. **The work comes home** (`TaskEnvironments.bringHome`):
   commits,
   branches,
   saved work,
   edits,
   what is staged,
   the task's folders and each ignored file `keep` names arrive in the task's working copy here.
   Each submodule checked out in the sandbox is checked out here again.
   A sandbox that cannot be read, is gone with work in it, or is in the middle of a merge or a rebase stops the move there.
   So does work that no reading carries, which the reason names (`submodulesInside`):
   a git repository in the working copy that is no submodule and that git does not ignore,
   a submodule with changes, or with commits, branches or saved work that its remote does not have,
   and in the task's folders a link, a git folder or a name on two lines.
   A sandbox answers that just before it stops, and the answer is the value of `home` in `environment.json` until a command runs in it again.
   So one that stopped with its work home is not started to be left, even while its account is paused or has used up its limit.
   It starts only for a file `keep` names, or when it has no such answer.
2. **The record says that it moved**, from where and why, and its commands run from then on where the project's Runs in says.
   Its key, branch, working copy, account and conversation stay the same.
3. **The sandbox is left, then deleted** (`leaveCloud`, `deleteLeft`).
   Its registered stops run in it first.
   While its provider does not answer, each tick tries again, and the record says that the sandbox is still there.

A move that stops at the first step leaves the task and its sandbox as they were,
and the timeline, the first mate and the crewmate hear why.
What a command installed outside the task's folders, and other ignored files such as build output, go with the sandbox, as the crewmate is told.

**A crewmate can say that its sandbox cannot do the work**,
naming what is missing in `sandbox_lacks` on its report (at most 300 characters; `SandboxLacks`).
The app reads that field alone, never a command's output.

- Where Automatic picked the sandbox, the task moves by itself at its next safe pause and says why.
  The placement saved at its start names the sandbox then (`automaticSandbox`), and nothing else counts as Automatic's pick.
- Where the captain, its parent or its project named it, one card asks: Move to a computer, or keep it there.
  The task never leaves without that yes, or the captain's own ask elsewhere, which takes the card down.
- Once the captain cancelled a move the app asked, the sandbox is their choice, and the crewmate's next word asks on the card.
