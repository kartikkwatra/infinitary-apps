# The locks Secrets are sealed to for the copies

The confirmed locks of the computers that keep a copy live in the protected authority record, as `standbyLocks` (`docs/devices.md`, "Secrets on a computer that keeps a copy").
A record without the field is from before it or was saved since by a build from before it.
Where the item below is missing too, the first seal on this build takes every lock in `<userData>/devices/standby-locks.json`, as that file stands then, and saves them to the record.
From then on that file is a copy of the record's list, written for older builds, and a change to it seals to nothing.
An older build reads the record and ignores the field, and a record it saves drops it.

The native custody item `standby-locks-head` keeps a mark of each lock in that list:
the first 16 bytes of a SHA-256 of its computer and key,
and for a lock with a post-quantum half a second one that covers the half too (`src/core/secrets/confirmedLocks.ts`).
It is written before the record at each save of the list, an empty list included, and at the first seal of a record that holds a list with no matching item.
No older build reads or writes it, not even those from 0.8.24-alpha.303 on that hold the list and keep no marks:
where one of those is followed by a build without the list and then by this one, the file is taken whole as on a first update.
It is also taken whole where a program deleted the item, before or after the older build's save.
A record without the field beside a held item is one an older build saved:
the next seal here takes from that build's file only the locks whose marks are held,
and saves them to the record.
A half whose mark is not held is dropped and asked for again with no confirmation.
A lock added or changed on the older build needs Keep Secrets there again, and one removed there stays removed, since that build's file no longer names it.
An item that cannot be read, or whose format this build does not know, trusts no lock; an unreadable one is tried again at the next seal.
The older build's Reset Infinitary leaves the item, which holds marks of public keys and no secret; a new home on this build writes its own list over it.
An older build's move to a Linux TPM leaves the item in the keyring, where this build reads it until it saves its own under the seal.

The sealed file for the copies, `<userData>/devices/standby-secrets.json`, carries `locks`: the same list, sealed beside the archive under its key.
A takeover or a move takes the list from there with the values, and an older build ignores the field.
A file sealed before this build has no `locks`: a computer that takes over from it keeps no lock of the others, and each needs Keep Secrets there again.
