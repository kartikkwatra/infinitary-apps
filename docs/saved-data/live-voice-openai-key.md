# The OpenAI key kept for Live voice

The settings row `live-voice-openai-key` holds the Secrets reference of the OpenAI key kept for calls (`docs/live-voice/openai-key.md`), never the key, in the shape `live-voice-key` has for Google's.
No row reads as no key, and no migration adds it.

Both rows' entries belong to the consumer `live-voice`, and Secrets forgets an entry of it that no row names (`SettingsStore.readLiveVoiceKeys`).
An older build knows only Google's row, so its Secrets forgets the OpenAI entry when it opens and leaves the row.
This build then finds no entry under the row's reference, clears the row and offers Add an OpenAI key again.
The Google key, the pick and its approval stay either way.
A row this build cannot read makes it forget neither key.
