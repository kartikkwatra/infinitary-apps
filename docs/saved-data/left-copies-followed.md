# Old copy entries in the outside-data ledger

A ledger an older first mate wrote can have a `left` list in `integrations/outside-reads.json`.
Those keys name entries in `hours` and `files` for copies that moved tasks left behind.
The first mate ignores the entries for those keys when it reads the ledger, without changing the live entries or the old copies themselves.
Its next ledger write omits the retired entries and `left`.
