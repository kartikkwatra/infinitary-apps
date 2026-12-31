# An update waits for words not yet sent

An update a person started waits while a window on the computer it updates records a dictation, turns one into words, or holds words not yet sent (docs/alpha.md, "Words not yet sent").
The crew's work an update reports (`work` in `inf:update:status` and `inf:update:hold`) and the home's update a view reads (`inf:home-update:status`) carry `words`, sent only while true, as an update waits for them.
The window opened beside a first mate a command started asks `inf:own-window:unsent-words` with one flag, whether it holds such words, at each change and again at each welcome, and the first mate keeps it until that window's connection drops.
A window or a phone from before the change reads no `words` and says the update saves work, with no task named.
A first mate from before the change refuses the request, and its update waits for no words; a window from before never asks it.
