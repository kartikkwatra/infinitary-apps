# A card's wide tables

The redraw this page describes is switched off (`REDRAW_TABLES` in `CardBody.kt`): a wide table shows as the card page itself draws it.
With the switch on, it works as follows.

A table that does not fit the body is redrawn on Android only,
by a second document-start script (`android/app/src/main/assets/card-tables.js`,
held by `tests/android-card-tables.test.ts`);
a table that fits and breaks no word stays as drawn.
Otherwise each column takes its longest word,
or up to 8.5 em:
it stays a table where those fit,
or scrolls sideways with its first column in place where that column takes at most 45% of the width,
and either way only if no cell then runs past six lines.
If not, each row is a block under its first cell, each value under its column's name.
A table with merged cells, pictures or controls only keeps its words whole and scrolls; tradeoff tables and playable previews are left alone.
The saved card and every other device's drawing are unchanged.
