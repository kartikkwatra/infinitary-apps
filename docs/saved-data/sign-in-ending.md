# A Google sign-in or a Discord token that is ending

A key of a Google sign-in, the secret of a Google client and a Discord bot's token leave Secrets once no saved record names them.
Each is written to `integrations/google-ending.json` or `integrations/discord-ending.json`, 0600,
before the record that names it changes or goes,
and stays there until it left Secrets (`EndingKeys` in `src/core/integrations/endingKeys.ts`).
Each file is there only while it holds one, and holds references to Secrets entries, never a key.
An MCP server's sign-in needs no such file, since its own record stays until then (`mcp-sign-in-ending.md`);
all three forget keys through the same `forgetEnded`.

A new key is written to the file just after Secrets took it and stays until its record is saved, so a sign-in the app closed on leaves none behind.
Only an app that closes between Secrets taking the key and that write leaves a key no file names.
A removed Google sign-in also keeps whose it was and the client it was made with, to ask Google to revoke it.

The next start ends what is left (`endLeft`):
it asks Google to revoke a removed sign-in, unless a saved sign-in stands on the same grant or a saved one cannot be read,
and forgets each key no saved record names.
While a saved Google or Discord record cannot be read whole, it might name one, so nothing is forgotten.
What a start that finds Secrets locked could not end stays for the next one.
A file that cannot be read is left as it is.

An older build does not read either file and leaves both where they are, and a newer build ends what they hold.
The records keep the shape they had, so no migration is needed.
