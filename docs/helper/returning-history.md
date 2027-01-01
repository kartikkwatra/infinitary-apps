# Returning a task’s history

A task that moved off a computer out of reach can bring its newer history home when that computer returns.
The first mate stages the incoming record under `crewmates/<task>/sessions.returning/`, beside `sessions.whole/`, and scrubs due words before moving it into the live record (`RecordCopy.copyAgain`).
The staged record has no writer, so the pass also checks its last line when it lacks a newline.
A database's older log goes before the newer database lands ([Files that only read right together](files-that-read-together.md)).
The live Antigravity store stays separate, even if an older worker still sends its own store.
Before reconnecting any worker, app startup checks only tasks with a pending away copy for abandoned `sessions.returning/` folders.
A failed removal does not stop cleanup for other tasks, and the live session folders are untouched.
