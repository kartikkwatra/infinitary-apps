A view may give or remove an OpenAI key of Live voice's own (`inf:live-voice:openai-key:set`, `inf:live-voice:openai-key:remove`), whose answers never carry the key.
The live voice settings answer gains an optional `openAiKey` beside `geminiKey`, with the same states: `none`, `kept`, `rejected` (OpenAI refused it) and `unavailable` (the home cannot keep a key).
A kept key makes OpenAI's voices ready with no connection saved, and a refused one that no connection stands in for locks OpenAI in `sources` with `key-rejected`, which only Google's row gave before.
An older view reads the answer strictly, so for a view whose hello lacks this change the home leaves `openAiKey` out and gives a refused OpenAI key as `no-account`; its Add an OpenAI key opens the custom API form, as before.
An older home sends no `openAiKey` and answers neither request, so a view then opens the custom API form too and never asks them.
