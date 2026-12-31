# An MCP server's sign-in that is ending

A sign-in that Remove or Sign in again is ending stays in `integrations/mcp-sign-ins.json`,
under an id no server has,
until the server was asked to revoke it and its keys left Secrets (`endSignIn` in `mcpSignIns.ts`;
`docs/integrations.md`,
"MCP servers that sign in").
A new sign-in is there the same way from before Secrets takes its first key until the server listed its tools with it (`signInFor`).
Each key it adds gets a reference of its own (`docs/secrets.md`, "App services"),
so one whose keys never reached Secrets ends without another's.
Only the secret of an app of the person's own may be shared with another sign-in.
The file keeps the shape it had, so it needs no migration.

`integrations/mcp-sign-ins-ending.json`, 0600 beside it, names each of those ids with the server's name and the network class it was added with.
It is there only while there is one.
A save writes it before `mcp-sign-ins.json` with the sign-ins of both sides, and after it with those that are left:
a stop between the two leaves ids no sign-in has, never a sign-in whose network class is lost.

The next start asks the server to revoke each such sign-in, at the address and under the network class kept with it,
and then forgets its keys (`endLeft`),
except one another sign-in still names.
It asks once: a server that cannot be reached then is not asked again, as with Remove.
The record goes only once its keys are gone,
so a start that finds Secrets locked leaves it to the next start.

A sign-in no server has that the second file does not name was left by an earlier build, or by one without sign-ins that removed its server.
It gets an id of its own at launch, so a server added later under the same name never signs in with it,
and ends the same way under the rules for a public address.
That happens only when `mcp.json` was read whole.

An older build does not read the second file and leaves it where it is.
It forgets the keys of every sign-in no server has and asks no server to revoke one.
Where another sign-in shares the secret of an app of the person's own with one of them,
it forgets that secret too,
and the server then asks for a sign-in with the app again.
