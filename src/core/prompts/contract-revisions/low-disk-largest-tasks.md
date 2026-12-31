# A low disk names the open tasks that hold the most

The captain approved naming the largest open tasks when a computer's disk runs low, so crewmates clear their own files before a cleanup card reaches the captain.
The `disk-filling` wake's volumes and the `line-wait` wake's `disk` now carry `largestTasks`: up to five open tasks that hold at least 1 GiB of that disk on their own, each with its folders and sizes, how the sizes were read and how many tasks the time limit left unmeasured.
When it names a task, the wake says to steer each one's crewmate to delete its own files it can make again, and to offer the disk look only if the disk still reads low after they answered; with none named, both wakes read as before.
The new read `computers.largest-tasks` answers the same on demand while a low-disk warning is open for that computer, for a low disk the first mate hears of from a report or a reading.
The Computer cleanup runbook's `guide.md` is the one home of when to ask for it; the wakes are the home of what to ask a crewmate.
When a warning opens and when it ends are unchanged.
The wakes cost about 200 tokens more when they name a task, the reads list about 50, and the fixed context does not grow.
