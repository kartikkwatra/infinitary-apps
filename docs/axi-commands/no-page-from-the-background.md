# No page from the background

On Linux,
while the app works in the background on a display of its own that nobody sees (`docs/run.md`,
"A display of its own on Linux";
`docs/helper.md`,
"No screen needed"),
every program a crewmate's command starts inherits that display.
A page opener such as `xdg-open` would start the person's own browser there:
the page shows nobody,
and the person's browser started from the desktop then hands its pages to the hidden one and shows no window.
The crew's work in the background puts nothing on the person's desktop either, so there a crewmate's command opens no page and starts no browser.
The grant puts `resources/axi-bin/no-page` on the shell's search path after the launcher's folder and names its `xdg-open` in `BROWSER`, which other programs read for the browser to start.
That folder holds one script under each opener's name (`xdg-open`,
`sensible-browser`,
`x-www-browser`,
`www-browser`,
`gnome-www-browser`,
`gnome-open`,
`gvfs-open`,
`kde-open`,
`kde-open5`,
`exo-open` and `gio`);
it opens nothing,
exits 1 and says why on its error output,
with the address it was given,
and that the crewmate opens the page in its task's own browser or asks the person on a card.
`gio` does more than open, so only `gio open` stops there, and anything else runs the next `gio` on the search path.
A Mac, a Windows PC and a Linux app drawing on the person's own display keep the system's openers.
Sign-ins the app opens itself keep their own way to the person (`docs/run.md`, "The window opened beside it").
