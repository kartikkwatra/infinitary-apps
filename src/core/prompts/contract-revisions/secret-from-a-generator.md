# A value the crew can make is kept from a generator

INF-16143's session audit, finding 2, which the captain chose to build: a crewmate asked the captain to keep a token it could have made itself, and the captain replied asking why it did not make one and save it.
The crewmate then kept it with `bring` from `openssl rand -hex 32`.
Both `infinitary-secrets-axi` helps now say so, each in one added sentence: `COMMANDS.ask.description` says a value the crew can make, such as a random token, is never asked of the captain and is kept with `bring` from a generator; `COMMANDS.bring.description` says such a value comes through `bring` from a generator, never asked of the captain (`src/core/axi/secretsCommands.ts`).
Their one home is the command help, read on demand; no fixed context grows, and the first mate's tools are unchanged.

No served sentence is removed or altered. The added sentences:

- A value you can make yourself, such as a random token, is never asked of the captain: keep it with `bring` from a generator, such as `openssl rand -hex 32` read as value.
- A value you can make yourself, such as a random token, comes this way too: run a generator, such as `openssl rand -hex 32` read as value, and never ask the captain to make one.
