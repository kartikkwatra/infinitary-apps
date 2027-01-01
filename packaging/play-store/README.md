# Infinitary on Google Play

The Android listing's text and shared graphics live here. A capture adds the generated pictures, and a listing request sends one capture's reviewed files (`docs/android.md`, “The listing”).

- `listings/<locale>/title.txt`, `short-description.txt` and `full-description.txt` hold the words in each of the 14 catalog languages. Play takes up to 30, 80 and 4,000 characters, respectively.
- `listings/en-US/graphics/icon/icon.png` is the 512 by 512 app icon, drawn from `.claude/skills/infinitary-design/assets/app-icon.svg`. Play rounds its corners.
- `listings/en-US/graphics/feature-graphic/feature-graphic.png` is the mark and the name in Space Grotesk, 1024 by 500 without alpha.

Play's locale codes differ from the App Store's: `ar` is `ar-SA` there, `ja-JP` is `ja`, `ko-KR` is `ko`, `pl-PL` is `pl`, `cs-CZ` is `cs`, `ru-RU` is `ru`, `zh-CN` is `zh-Hans` and `zh-TW` is `zh-Hant`. Play shows every language the English pictures unless a language has its own. The production listing prepares all 14 sets.

- `headlines.json` holds the words above each phone picture, in each language.

## Capture and review

Request `android.yml` from `main` with `parts: play-listing`. A capture from another branch works for a look, but a listing request refuses it. This uses free hosted Ubuntu emulators and needs neither the Play sign-in nor the upload key. It does not publish. The `play-store-listing` artifact contains the copy, graphics and 15 pictures in each language. They show the installed app in that language, joined to a disposable computer that carries the launch video's made-up work (`tests/helpers/phoneLaunchWorld.ts`), as the App Store's pictures do:

| Screens | Official emulator profiles | Pictures |
| --- | --- | --- |
| Phone | `medium_phone` | Eight portraits at 1080 × 1920, each a headline above a whole screen: the crew at work, Tasks, a deck of cards, a change's risks and proof, three computers' crews, a sales report, a personal panel and the first screen. |
| Foldable | `foldable_1_1`, `foldable_4_3` | Square inner at 2106 × 2106 with a card, wide inner landscape at 2688 × 2016 with the crew, and outer portrait at 1260 × 2016 with the sales report. No words. |
| Tablet | `medium_tablet` | Four landscapes at 2560 × 1440: the crew, a deck of cards, a change's proof and map, and the sales report. No words. |

Phone pictures are 9:16 and tablet pictures 16:9, the shapes Google asks for before it features a listing. A headline names no price or promotion, and its picture holds the screen its words describe. [Play's preview rules](https://support.google.com/googleplay/android-developer/answer/9866151) name the limits; [Google's capture guide](https://developer.android.com/google/play/requirements/screenshots-android-cli) names the profiles.

Check every picture at readable size: the language and the screen should match its headline, with no clipped or covered words, blank content or unintended system UI. Every picture is an opaque PNG no larger than 8 MB. No sets are committed.

## Sending it

Request `android-release.yml` with `listing_run`, the id of the reviewed capture's run, and every other field as it is. It sends exactly that run's `play-store-listing` files and no build. GitHub keeps them for 14 days, and the request refuses an expired capture. A build's move sends no listing.

The request runs `node scripts/android-release.ts check-listing packaging/play-store --move` on those files before publishing. A missing locale, an empty or over-limit text field, a missing headline or one that names a price, a missing picture, or a picture of the wrong shape refuses the request. Without `--move`, the check accepts the repository's text and shared graphics before any screenshots have been generated.

Gradle Play Publisher publishes the copy and supported graphics, including phone and 10-inch tablet screenshots. The [Android Publisher API](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images/upload) does not expose the foldable slot. The crew uses the reviewed artifact to stage the three PNGs per locale in Play Console's Foldable Screenshots and confirms those slots before the listing request. A green artifact check does not show that Play Console has those pictures. Console edits and release remain separate approved steps.
