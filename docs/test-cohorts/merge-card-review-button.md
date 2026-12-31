# Tests of a merge card's Review carefully button

`src/core/orchestrator/crewmateCards.reviewCarefully.test.ts` drives the kept merge fixture's real project folder, so it runs real git, at the run's own priority.
Each merge setting shows 150 merge cards in one task, every combination of care, `asks_first`, merge answer and another direction's reading it lists.
Its budget is 15 s: the slowest setting takes 2.8 s at its fastest on the Linux check machine.
