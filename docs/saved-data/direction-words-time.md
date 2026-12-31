# When a direction's words were given

Knowledge schema 7 adds `heard_at` to `direction_heard`: when the captain gave the words that revision's mark cites, in milliseconds (`docs/knowledge.md`, "Heard from the captain").
It is null on a revision that was not heard, and on one saved before this time was kept, which counts from when it was saved.
An earlier build refuses a schema 7 collection as it refuses any newer one, so its new agent work pauses until a build that knows the schema opens it.
