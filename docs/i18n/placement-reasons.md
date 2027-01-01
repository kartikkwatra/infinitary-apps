# The wait that names each computer's own reasons

The Automatic wait that names each compared computer's own reasons (`placementWait` in `src/shared/placement.ts`) is saved as one flat list (`saidList`), with an item for each computer and reason.
A fact fills its blanks one level deep,
so a reason cannot fill a computer's message;
each item is the reason's own message with a blank for the computer's name instead (`placeReasonCpuBusy` and its kin),
and a computer's name repeats once per reason.
Out of reach has connecting, updating and restarting variants, chosen as the "Compared computers at start" lines choose them.
This computer's own reasons are messages of their own that say this computer in each language (`placeReasonCpuBusyHere` and its kin),
since an item's blank cannot take this computer as a place (`PLACE_SAID`).

A list or a tally may stand as the whole fact as well as fill a blank, and its items may fill their own blanks.
The window words such a list with `wordSaid`, and both phones with `PhoneWords.word`, joining the items with `PhoneFormats.list`; a phone from before shows the English saved beside the fact.
The phones' parity fixture (`Fixtures/PhoneWords.generated.json`) holds a list whose item fills its own blank, and a list and a tally that stand as the whole fact.
