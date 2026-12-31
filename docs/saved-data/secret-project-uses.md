# Secrets a project may keep using

For this project is saved in its own file,
`<userData>/secrets/project-uses.json`,
with its digest in the native custody item `project-uses-head` (`docs/secrets.md`,
"For this project"),
so the protected authority record and the task allowances' file keep their shape and no migration runs.
Both are absent until the first For this project, and an absent item reads as no yes.
An older build reads neither, so every task of the project asks again there, and its Settings lists no project.
Back on this build,
a yes saved before stands only while its project is still here and its secret is still at the version and record it names,
so a secret replaced or a project removed on the older build asks again.

In the journal (`<userData>/secrets/history.jsonl`),
the requested line of a use a project's yes covered carries `forProject: true`,
as does the history item read from it,
and the approved line of a use that gave a yes carries `project`,
the project's id.
An older build ignores both and shows a covered use with no approval words.
A recovery archive leaves `forProject` out,
since an older build reads an archive strictly,
so restored history shows such a use with no approval words.

The older build's Reset Infinitary leaves the `project-uses-head` item, which holds a digest and no secret and matches no file a new home writes.
