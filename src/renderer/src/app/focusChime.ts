/** A rising fourth, in Hz: two soft sine notes. */
const NOTES = [659.25, 880];
const NOTE_GAP_SECONDS = 0.14;
const RING_SECONDS = 0.9;
const LEVEL = 0.12;

/** How many chimes this window has played, on the root element, where a journey reads it. */
let played = 0;

/**
 * The one sound of focus mode: a card that asks something arrived. It plays
 * with Ambient music off; its caller keeps it out of a recording or a call.
 */
export function playFocusChime(): void {
  played += 1;
  document.documentElement.dataset.focusChimes = String(played);
  const audio = new AudioContext();
  for (const [at, frequency] of NOTES.entries()) {
    const start = audio.currentTime + at * NOTE_GAP_SECONDS;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(LEVEL, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + RING_SECONDS);
    gain.connect(audio.destination);
    const note = audio.createOscillator();
    note.frequency.value = frequency;
    note.connect(gain);
    note.start(start);
    note.stop(start + RING_SECONDS);
  }
  setTimeout(() => void audio.close(), (RING_SECONDS + NOTE_GAP_SECONDS * NOTES.length) * 1000);
}
