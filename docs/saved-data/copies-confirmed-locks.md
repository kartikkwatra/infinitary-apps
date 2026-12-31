# The locks Secrets are sealed to for the copies

The confirmed locks of the computers that keep a copy live in the protected authority record, as `standbyLocks` (`docs/devices.md`, "Secrets on a computer that keeps a copy").
A record without the field is from before it: the first seal on this build takes the locks in `<userData>/devices/standby-locks.json` once, as that file stands then, and saves them to the record.
From then on that file is a copy of the record's list, written for older builds, and a change to it seals to nothing.
An older build reads the record and ignores the field; a record it saves drops it, so the next seal here takes that build's file once again.

The sealed file for the copies, `<userData>/devices/standby-secrets.json`, carries `locks`: the same list, sealed beside the archive under its key.
A takeover or a move takes the list from there with the values, and an older build ignores the field.
A file sealed before this build has no `locks`: a computer that takes over from it keeps no lock of the others, and each needs Keep Secrets there again.
