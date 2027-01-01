package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-new-version` part (scripts/android-test-plan.ts), what the iPhone's `testCardOffersNewVersion` checks: the
 * captain's choice on the plan for shared items, "The card that shows your finished change also has Share new version. It
 * adds a button to a card you already get." (docs/listing-share.md, "Offered when a change is finished").
 *
 * Data: the settings home's own shared runbook, changed by one crewmate whose note is up (`new-version-card`).
 * Completion: the note names the runbook, its press starts the runbook's one share task and leaves the note up with its
 * Got it, the line then says a card asks before anything is public, and Got it still closes the note.
 * Resources: this part's own emulator and test home; no account, sign-in or signing material.
 */
@RunWith(AndroidJUnit4::class)
class CardsNewVersionJourney : SettingsJourney() {
    @Test fun noteOffersNewVersion() {
        launchFresh()
        join()
        val fixture = home("new-version-card")
        val title = fixture.getString("title")
        val item = fixture.getString("item")
        val heading = By.res("card-title").text(title)
        requireVisible(heading, "the finished change's note", REACH_MS)
        waitForShownBodyRevealed()

        val line = By.res("card-new-version-line-$item")
        val share = By.res("card-new-version-$item")
        assertEquals("The note's line\n${dump()}", fixture.getString("changed"), reveal(line, "the line naming the runbook").text)
        val button = reveal(share, "Share new version")
        // Compose says a labeled button's own name on a node inside it.
        assertEquals(
            "What a screen reader says of the button\n${dump()}", listOf("Share a new version of Release checklist"),
            (listOf(button) + button.children).mapNotNull { it.contentDescription },
        )
        requireVisible(By.res("note-done"), "the note's Got it")
        still("card-new-version")

        reveal(share, "Share new version").tapWhenStill()
        val sharing = fixture.getString("sharing")
        requireSoon("The note never said the runbook is being shared", REACH_MS) { device.findObject(line)?.text == sharing }
        requireThat(waitForGone(share, WAIT_MS), "A second press could start a second share")
        keeps("shared.sharing.$item", "share")
        requireVisible(heading, "the note after the press")
        still("card-new-version-sharing")

        reveal(By.res("note-done"), "Got it").tapWhenStill()
        requireThat(waitForGone(heading, REACH_MS), "Got it must still close the note")
    }
}
