# Words sent as a computer returns

`src/core/placed/placedReturnWords.bounded.test.ts` has a budget of 15 s (its slowest case's fastest Linux check run was 2.3 s).
Its first three cases each restart a computer that runs work six times over a real connection, once for each step of its return, with real Pi there.
The other five each hold one conversation there: one restarts that computer once, one drops the connection while it works, and three have it refuse a message.
