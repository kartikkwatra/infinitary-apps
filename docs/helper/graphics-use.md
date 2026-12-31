# The graphics chip's use

On a Mac with an Apple chip a resource reading carries `graphics.busyFraction`,
the share of the graphics chip in use by its driver's own figure (`read_busy`, `scripts/graphics-use.c`).
It is read just after the last process listing of a reading.
Each task's share, and `other`, also carries `graphicsFraction`,
the share of the chip its programs used between the two process readings, at most the whole of it.
A task's Use line names it, and a memory warning leaves it out.

Both are absent on every other computer, on an older one and where the chip does not answer, and a task's share also while one of its programs cannot be measured.
Absent is unknown, never 0, and costs the rest of the reading nothing.
Apple documents none of the driver's values, so each is read only when it has the type expected of it.
One of another type, or a connection that does not tell its program or its time, is a chip that does not answer.
A connection that has drawn nothing yet has an empty list, which is 0.

## The program that reads it

A system call given a value it does not take ends the process that made it,
which no `catch` stops, and the driver's values are undocumented.
So one lasting program makes the reads (`infinitary-graphics-use`, `scripts/graphics-use.c`),
on the home computer and on a computer that runs work,
and the app only asks it (`GraphicsReader`, `src/core/placed/graphicsReader.ts`, through `src/core/placed/macGraphics.ts`).
It is written in C, since a helper process of the app's own held 26 MB for the same reads.
No reading starts a program while it lives.

The build compiles it for both Mac chips (`scripts/build-load-supervisor.ts`).
It ships in the app's `load-bin`, signed as every program there is, and `scripts/verify-app.sh` refuses an app without it.
Each line of its input asks for one reading, and it answers with one line of JSON,
from which it leaves out whatever the chip did not answer.
It ends when its input does, even while the driver holds a read, so it never outlives the app.

- A program that ends in the middle of a read costs that reading's graphics figures, and the next reading starts another.
  Since macOS records each crash and may show it to the person,
  the start after that comes at least a minute after the last,
  and each later one waits twice as long as the one before.
- A reading waits at most 250 ms for the answer, then goes on without it.
  A program silent for 10 seconds is ended.
- A program that sends a line that is not whole JSON is ended, and nothing it sent after that line counts.
- A Mac whose chip answers nothing, such as an Intel Mac, has the program ended, and started again only by the same waits.

The program starts with the first reading, so the first readings after the app starts may carry no graphics figures.
Only the resource sampler asks: every other reader of the process table goes without them.

What a run that fills the chip leads to is in `docs/heavy-runs.md`, "A run that fills the graphics chip".
