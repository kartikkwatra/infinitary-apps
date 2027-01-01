# Closing the app while an MCP server's sign-in ends

`src/core/integrations/providers/mcp/mcpIntegration.signInEnding.bounded.test.ts` ends and tries sign-ins through the integrations service,
with a stand-in MCP server and its sign-in on local HTTP servers and real Secrets on disposable custody.
Its examples have 10 s each, as the sign-in tests beside it do.
Its twelve bounded cases have 60 s each:
each closes the app once at every step its ending goes through,
before a start that finds Secrets open and before one that finds it locked,
eight worlds at a time,
every one with servers and Secrets of its own.
The slowest case took 17 s on a Linux runner and 31 s on a busy Mac.
