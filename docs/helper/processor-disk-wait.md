# A core that only waited on the disk

The resource sampler reads a processor delta as unknown when it is empty (`docs/helper.md`).
A delta is empty when a processor's counters did not move;
on Linux only when none of them did,
since Node leaves out a core's disk-wait,
soft-interrupt and stolen time,
and a core that spent the whole window there weighs nothing in the idle fraction.
