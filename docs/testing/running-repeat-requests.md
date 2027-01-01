# A repeat of a whole phone request still running

Repo rule: this is how this repository's requested phone and Android checks treat a repeat, and no app behavior reads it.

A whole phone or Android request sent again with the same inputs at the version of an earlier request that is still going runs nothing:
the `request` job's `repeat-guard` step (`scripts/phone-repeat-request.ts`) fails before the chooser,
naming the oldest such run still going,
whose result is that version's proof.
A run decided at that version is read first,
so a refused repeat that is still ending never stands in for the pass or failure before it.

The `replace-older-request` job keeps that running request rather than cancelling it for the repeat (`docs/testing.md`, "What a task branch requests"):
its `keep-same-version` input holds the guard's condition,
and with it a newer request at an older one's version cancels it only when their inputs differ.
On the phone those inputs keep `priority` (`repeat-leave-out`, a second mark beside the request's own),
so a request sent again at a new priority still replaces the waiting one (`docs/testing.md`, "A check's place in line").
A request at a new version, a request of named parts and every journeys request replace the older one as before.

`tests/phone-repeat-request.test.ts` holds the refusal and that `keep-same-version` matches the guard's condition,
and `tests/workflow-request-groups.test.ts` holds which runs the replace step cancels.
