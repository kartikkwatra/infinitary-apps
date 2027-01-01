# Signing in again to an MCP server

`src/core/integrations/providers/mcp/mcpIntegration.signInAgain.bounded.test.ts` signs in again through the integrations service,
with a stand-in MCP server and its sign-in on local HTTP servers and real Secrets on disposable custody.
Its examples have 10 s each, as the sign-in tests beside it do.
Its fourteen bounded cases have 60 s each (Linux fastest 11.4 s for 61 worlds): each runs 26, 61 or 81 worlds, eight at a time, every one with servers and Secrets of its own.
