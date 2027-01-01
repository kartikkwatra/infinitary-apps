A refused `crewMemoryEvent` may carry `committedPeakBytes`, the most memory the refused run had committed, the refused request included.
A run that left its line may carry `peakCommitted: true`, and a run past its ask `overAsk.memory.committed: true`, which say the figure beside them is committed memory, as Windows counts it, rather than resident memory.
With `countedSinceRestart`, a committed peak still covers the whole run where Windows counted it for the run's job; only the readings start again.
An older reader ignores all three and reads the figure as resident memory; an older Windows computer leaves them absent, and its notice says no figure for the refused run.
