# Paths of kept texts and files

A message's or card choice's saved text or file entry (`docs/saved-data-compatibility.md`,
"Attached files kept with a message or a card's choice") holds the whole `path` its copy was written at.
A home that moved to another computer does not rewrite it:
a reader finds the copy in this home's own folder by the names that end the path (`src/core/keptFile.ts`),
so entries saved by any home read the same,
and no migration or saved-data format revision is needed.
An older build opens the saved path itself,
so on a moved home it finds no copy;
it rewrites and deletes nothing.
