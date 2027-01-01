# Community in Settings

Community is the last row under First mate, as on the iPhone (`docs/ios.md`, "Community").
It has the same switch, Find, Added and Mine, with GitHub, Discord and X under Find (`PhoneCommunity`, `CommunityPage.kt`).
A press that raises a card closes Settings and shows the computer's consent card on Home once that card has reached the phone, unless the person left the page first.
A shared item opens on its own page over its side (`CommunityItemPage.kt`), with what the iPhone's page holds, and panels are tiles of their pictures, two across on a phone and more on a tablet.
Each link opens in the phone's browser with no computer in reach.

`PhoneCommunityTest` checks,
on a real session over a stand-in computer,
that no press leaves a phone that may only read,
is out of reach or is joined to a computer too old for that side,
and that a page or a picture is asked only of a computer that answers it.
The settings-community journey drives the three sides and the settings-items journey Find's orders and the item pages, both on the home the settings-pages journey uses, on a phone and the tablet.
