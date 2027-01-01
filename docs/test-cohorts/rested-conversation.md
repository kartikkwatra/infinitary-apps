# A rested conversation on another computer

`src/core/placed/restedConversation.test.ts` has a budget of 15 s, as `placedReturnWords.bounded.test.ts`.
Each of its two cases joins a computer that runs work over a real connection,
starts a task there on a scripted Claude client and restarts the home in the middle of its turn,
with real git on both sides of the task's working copy.
