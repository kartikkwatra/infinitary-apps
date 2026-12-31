# The web page's opening screen

What a paired browser shows from the page's first answer until the first card, or the empty stage, can be read: the first mate and one line.
The words are the first thing read, and the layout appears only with the first card, so no skeleton stands in for it.
The page is never a surface without words.

- **The first mate**: the tesseract held still, 300 pixels square, drawn from the accent and `--fg-3`, its lower edge 12 pixels closer to the line than its box; 150 pixels on a screen under 560 pixels tall.
  It never spins and nothing else moves, so reduced motion looks the same.
- **The line**: 14/20 in `--fg-1`, centered, at most 340 pixels wide, after an 8-pixel hollow dot in the accent.
  One line says one thing: "Reaching Mac mini…", then "Loading your cards…".
  It is a status for a screen reader, which hears each new line once.
- **The count**: after 3 seconds of download the line becomes "Loading Infinitary… 52%" in tabular figures, over a bar 220 by 3 pixels, the accent on `--fg-3` at 30%.
  The percentage rounds down, so it never says 100 while a file is on its way.
  Never "Downloading", never megabytes, and never a bar without its number.
- **When it stops**: the first mate dims to 55%, the dot fills with `--warn`, and under the line come one sentence in `--fg-2` on what to check, Try again as the filled button, 44 pixels tall, and "It also tries again by itself." in `--fg-3`.
  "Out of reach" is the line for a computer that keeps silent and for a device that is offline; "Part of Infinitary did not arrive" is the line for a file that failed.
  A press puts the first mate and "Reaching…" back while it tries, with the button in its place and its focus kept.
- **Pairing and last words**: "Pairing this browser…", the form for a pasted link, and "This browser is not paired" take the same place.
  Last words carry no dot, since nothing is under way.

The colors and language are those the window last had in that browser, dark and English on a first visit.
The screen carries its own styles under the tokens' names, since it draws before the window's style sheet arrives; Space Grotesk takes over from the system's face once it is there.
Behavior: `docs/browser-door.md`, "The opening screen".
