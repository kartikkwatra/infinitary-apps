# Readings rest unseen

A window renews its demand for the computers' readings (`docs/helper.md`, "Shared live readings") only while it can be seen (`windowSeen`, `src/renderer/src/ambient/windowSeen.ts`).
For its Use cells and its panels' `computers.resources` reads alike,
`renewWhileSeen` (`src/renderer/src/plugins/reads/renewWhileSeen.ts`) asks nothing while the window is minimized,
hidden,
covered or on another Space,
or while its computer's screen is locked,
asleep or showing a screen saver.
It asks at once when the window can be seen again.
A panel that starts reading in a window that cannot be seen still gets its first reading, and a Use cell opened there asks when the window is first seen.

Each window rests on its own, so another window that shows a reading, on this computer or another, keeps the rounds going, as does crew work.
After more than the fifteen-second lease unseen, the figures kept from before are stale, so a Use cell can say Use unavailable until the round its ask starts answers.
