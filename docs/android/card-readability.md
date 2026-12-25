# A card's fill, small grey text and left edge

A card is filled with the theme's card surface (`cardFill`, `--bg-2`), as the desktop and the iPhone fill it, so grey body text reaches 4.5:1 in every light theme (`CardContrastTest`).
Text at 12 sp and below that would use the faint grey (`palette.muted`) uses `palette.small` instead, the darker secondary grey in light themes.
The body's view is 4 dp wider each side than the card's 16 dp margin, because the card page pads its own body by 4 dp, so the words start at the title's edge.
These readability fixes are Android only, by the captain's choice that the iPhone app is a direction, not the final word.
