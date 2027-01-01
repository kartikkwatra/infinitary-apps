# The translucent window

The main window is see-through on macOS (captain's build from the prototype `crew-translucent-window-prototype`, 2026-09-27): the desktop shows through the whole window, blurred and tinted.
A shown macOS window uses the native under-window material, except while its page covers it whole ("Truly solid" below).
The tint defaults to 40 percent opacity, adjustable from 0 to 100 percent in Settings → Appearance.
Every other desktop keeps the opaque void, so its Settings has no Window wash row (`docs/architecture.md`, "Desktop platform facts").
No island surfaces; hairlines at 1.5x, halo at 1.2x, no vignette, no text halo.

## What draws what

- **macOS draws the material.**
  A shown Mac window requests Electron's `under-window` vibrancy with an active visual effect and background `#00000000`, on macOS 26 as well as earlier releases.
  The material samples behind the window; the window is not marked `transparent`.
  The native blur is system-drawn, not CSS blur.
  The captain compared a disposable shown material.
  The wash defaults to 40%: at 0% a bright desktop showed through the Dark material as mid-grey, where quiet text and the message box's hint could not be read.
  40% was chosen from a stand-in color for that grey, not a reading of the material itself; the message box's hint takes `--fg-3`, never the browser's own placeholder grey.
- **The renderer draws the tint, once.**
  The preload reads the material from its argv (`src/shared/windowMaterial.ts`, passed as `additionalArguments`) and marks `<html data-window-material>` before the first paint; on a translucent window `design/styles.css` paints `--material-tint` (the void color) at the chosen wash opacity.
  The default is 40%; the slider spans 0–100% opacity: dark #05070d, light #eef1f7, or a color theme's own background (`docs/themes.md`).
  One-time conversion maps the old 78%-ceiling settings to actual opacity; old full/default wash becomes 20% on that conversion.
  A subsequent one-time migration moves saved 20% to 0%, leaves other opacities alone, and records completion even when no wash is saved.
  A third one-time move (`wash-default-forty-v1`, after that one) moves saved 0% to the 40% default, deliberate choices of 0% included, leaves other opacities alone, and records completion even when no wash is saved.
  Later choices of 20% or 0% are preserved.
  The app root is clear.
  Nothing else paints a window-sized surface.
- **No new blur layers.**
  Every `backdrop-filter` the app draws re-samples the animating character every frame; the card already does and stays the only one.
  Panels are chromeless, the voice input's shell is clear over the tint (its hairline is the shell), and cards paint opaque `--bg-2` with no backdrop blur (legacy acrylic token names remain); the picture viewer’s modal blur is unchanged.

## Truly solid

At a 100% wash, or under macOS's Reduce transparency, the page covers the window whole, so the running window also gives up its material: no vibrancy, and the page's own `--bg-0` as its backing color.
The picture is the same; what goes is macOS's work.
Painting the page alone saves nothing,
because macOS still blurs the desktop beneath an opaque page each time something moves:
in a virtual Mac,
with 238 crew at 60 frames a second,
macOS's share of the GPU was 30.3 points at the 40% wash,
30.5 at 100% over the material and 12.1 once solid.

- **The page decides when.**
  Only the page knows what it has painted, so `src/renderer/src/app/windowSolid.ts` asks and `setWindowSolid` (`src/main/windowMaterial.ts`) switches, over the window's own `inf:window:solid`.
- **Going solid**, the page finishes its fade to opaque first, then the window switches.
- **Coming back**, the window takes its material back first, then the page fades down.
  Until the window answers, `data-window-solid` on `<html>` holds the body opaque, whatever the wash or the setting says by then.
  In the other order the desktop would vanish or appear in one frame.
- **The backing color follows the theme** while the window is solid, since a resize shows it before the page draws there.
- **A page that starts over** gets a see-through window again and asks anew, so the two never disagree after a reload.
  A window opened at 100% starts with its material and gives it up once its page has drawn.
- `<html data-window-material>` stays `translucent` throughout: it says what the window can be, and Settings keeps its look on the glass.

## What moved with it

- `--line-1` is 0.20 in dark and 0.18 in light, so hairlines read over the material.
- `--fg-3` is `#7a86a0` in dark and `#6c7891` in light: dim text (times, keys, group labels) was at 3.6:1 on the opaque void and would fall under 3:1 on every desktop; lifted one step it reads 5.5:1 on the void.
- `--halo-boost` (1.2) is read by the character like `--wire-boost`, and lifts the ambient glow and the composited halo.
- The captain's theme is also the window's: `src/main/app.ts` writes `nativeTheme.themeSource` from the shell preferences and follows every write, so a dark material never sits under light tokens or the reverse.

## Settings on the glass

Settings was drawn for the opaque void: its rows paint solid `--bg-1`, which over the desktop read as near-black slabs, and its `--fg-3` labels fell under 3:1 on a mid-grey desktop.
On a translucent window, and only there, Settings is retuned (`settings/settingsScreen.css`, design skill `components/core/SettingsTabs.prompt.md`):

- **The page dims.**
  While Settings shows, `design/styles.css` raises the body's one tint to `max(wash, 65%)`, fading over `--dur-med`, and leaving Settings fades it back.
  No second window-sized surface appears, and a wash above 65% is kept.
  Below 65%, moving the Window wash slider shows no change until Settings closes.
- **Boxes take 55% fills.**
  Inside the shown section, `--bg-1` and `--bg-2` are redefined as the theme's own value at 55% over clear, so every box Settings draws picks up the hue behind it; the chosen tab takes `--bg-1` at 55% and hover `--bg-1` at 35%.
- **Rows group by section.**
  A Settings row next to another row gives up its inner corners and the stack's 12 px gap, so each section's rows sit in one box parted by `--line-1` hairlines.
- **Quiet text lifts.**
  Tab labels at rest, section labels and row descriptions use `--fg-2` instead of `--fg-3`.
- **Menus stay solid.**
  A menu drawn inside a section floats over the boxes and figures under it, so it paints the theme's opaque `--bg-2`, kept as `--settings-solid-bg-2`, as Usage's Cost per task filters do.

Reduce transparency answers with the opaque Settings, as do hidden windows and other desktops, which never mark the window translucent.

## What stays opaque

- Every hidden window (an e2e run, the panel capture window) keeps the `#05070d` backing and its body paints the opaque `--bg-0`, so every pixel probe reads the frames it always did; every other platform is opaque too.
  Chromium composites the page over the color the window was created with, so a hidden window keeps an opaque backing that matches the theme.
- Reduce transparency in macOS accessibility: `design/styles.css` answers `prefers-reduced-transparency: reduce` by painting the body `--bg-0` again, and the window turns truly solid under it.

## Evidence and tests

`src/main/windowMaterial.test.ts` pins the option choice and the running window's switch,
`src/renderer/src/app/windowSolid.test.ts` plays every order of nine steps - wash moves,
Reduce transparency,
a fade ending,
the window's answer or refusal - and checks that no see-through page ever stands over a solid window,
and `src/shared/windowMaterial.test.ts` the argv handshake;
`tests/e2e/opaqueVoid.ts` checks that a window not marked translucent paints the opaque `--bg-0` under the 40% default wash:
`phase0-guardrails` reads it in the hidden Mac window and on Linux,
and `tests/windows/installed-windows.spec.ts` in the installed app's shown Windows window.
`appearance.spec.ts` covers the Settings control and its persistence, and `window-wash.spec.ts` the move of saved 0% to the 40% default through a relaunch; `settingsStore.test.ts` covers the conversion itself.
The translucent material itself runs only in a shown window, which the windowless e2e never opens: verify it by hand in a scratch run of the built app, capturing both themes when Screen Recording access is available.
The reduce-transparency fallback has no automated test either: Playwright cannot emulate that media feature, so check it by hand in System Settings.