/** The Settings item Call with no voice picked names, which opens the Models heading. */
export const LIVE_VOICE_ITEM = "live-voice";

/** Where Call with no voice picked puts focus: the first voice to pick, else the first unlock step. */
export const LIVE_VOICE_LANDING = "[data-live-voice-land]";

/** The menu on Google's or OpenAI's row that replaces or removes the key kept for its voices. */
export const LIVE_VOICE_KEY_MENU =
  ':is([data-live-voice-source="gemini"], [data-live-voice-source="openai"]) [aria-haspopup="menu"]';
