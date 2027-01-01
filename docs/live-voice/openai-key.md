# The OpenAI key kept for Live voice

**Add an OpenAI key** on OpenAI's row asks for an API key and nothing else, in the dialog Google's key uses (`LiveVoiceKeyDialog`, `src/renderer/src/settings/LiveVoiceKeyDialog.tsx`).
Keeping it makes GPT-Live and GPT-Realtime ready to pick, with no connection saved and no chat model added.
The pick's approval screen and test call are the same ones (`docs/live-voice.md`, "Settings").

## Where the key goes

The key is a Secrets entry of its own (consumer `live-voice`), named by the settings row `live-voice-openai-key`; nothing reads it back.
Its broker, `live-voice-openai` (`src/core/call/openAiVoiceKey.ts`), spends it on two requests, both to `https://api.openai.com/v1`:

- **Whether OpenAI takes it**: `GET /models`, which bills nothing, when the key is kept or given and each time Settings asks for the group.
  It follows no redirect.
- **Each session of a call or test call**, opened by the code a connection's voices use (`src/core/pi/openAiVoiceSocket.ts`), under the same address and network checks.

The broker opens the connection itself, so a call holds the open connection and never the key.
**Remove the OpenAI key** forgets the entry and ends a call open on it.

## What OpenAI's row says

| What OpenAI answered | The row |
| --- | --- |
| It takes the key | ready |
| 401 | not connected, asking to replace the key (`key-rejected`); with a connection, ready, and a line says calls use that connection ("Beside a connection") |
| 401 naming a missing scope | ready: the key is limited to some requests and may not list models, which a call never asks for |
| Anything else, or no answer | ready, since none of it is about the key; the pick's test call says what a voice cannot do |

Replace and Remove sit in the menu on OpenAI's row while a key is kept, a refused one included.

## Beside a connection

A custom API saved for OpenAI's own address with a key still makes both voices ready (`docs/live-voice.md`, "OpenAI").
With both, calls use the key kept here, and a connection's when OpenAI refuses it or Secrets no longer holds it.
A call can be the first to find that out, since nothing asks OpenAI between one look at Settings and the next.
So a session refused on the kept key asks OpenAI about the key again, and once OpenAI refuses it there too, opens on the connection (`openOpenAi`, `src/core/call/liveVoiceModels.ts`).
The key then reads as refused, and calls go straight to the connection until it is replaced, Settings finds it taken again or the app restarts.
Removing one leaves the other in use.

A computer that cannot keep a key, or a first mate's computer from before this one, has no key of its own to offer, so **Add an OpenAI key** opens the custom API form there, filled in for OpenAI.

A live voice typed as a model in the custom API form shows a line right under its ID saying it is no chat model and where Live voice is (`isOpenAiLiveVoice`, `src/shared/liveVoice.ts`).
The line refuses nothing: Save's own check decides.

## What a call reads

OpenAI refuses a key in two shapes.
GPT-Live's address answers the connection with a 401.
GPT-Realtime's accepts it, sends an `invalid_api_key` error and closes.

OpenAI's model list also takes a key whose account has no credit, so its row reads ready.
The pick's test call is then the first to meet the limit.
It comes as a 429, or as an error whose type or code is one OpenAI gives its 429s, such as `insufficient_quota`.

A passing fault at OpenAI comes as a 500 or 503, or as a `server_error` or `service_unavailable_error`.
It reads as a voice that could not be reached.

`setupRefused` (`src/core/call/voiceSession.ts`) reads the errors for both voices.
None of the three says anything about the model, so none marks it unable to call.

## An older window

A view from before this key gets no `openAiKey`, and `no-account` in place of a refused OpenAI key (`liveVoiceOpenAiKeyFor`, `src/core/connection/liveVoiceOpenAiKeyCompatibility.ts`).
