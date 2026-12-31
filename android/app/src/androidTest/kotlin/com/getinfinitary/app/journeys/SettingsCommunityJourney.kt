package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `settings-community` part (scripts/android-test-plan.ts), what the iPhone's `testSettingsCommunity` checks: Settings'
 * Community (docs/android/community.md) lists the runbooks and panels people share, whose Add raises the computer's
 * consent card here, and the project's own pages, which need no computer; the approved plan for its tabs adds what was
 * added, with Remove, and what the person made, with Share.
 *
 * Data: the test home reads a public list of 41 runbooks and panels from its own loopback address, one of them added at an
 * older version, and the person made five runbooks, one in each standing the list gives a made item
 * (`tests/helpers/phoneSettings.ts`).
 * Completion: each side shows what the computer holds, and each change made here is the computer's own afterwards
 * (`settings-state`). Resources: this part's own emulator and test home; no account, sign-in or signing material.
 */
@RunWith(AndroidJUnit4::class)
class SettingsCommunityJourney : SettingsJourney() {
    @Test fun showsWhatPeopleShareAndTheirOwn() {
        launchFresh()
        join()
        community()
        communityOwn()
        requireEveryFact()
    }

    /**
     * INF-17153's approved plan, "Community on the phone apps": the rows people share with their search, a refused add's
     * reason, out of reach, and Add, which closes Settings on the computer's own consent card.
     */
    private fun community() {
        tap(By.res("settings-button"))
        rowSays("community", "Runbooks and panels people share")
        pressRow("community")
        val recap = By.res("community-item-evening-recap")
        val clock = By.res("community-item-tokyo-clock")
        val addRecap = By.res("community-add-evening-recap")
        fact("A shared runbook names its author, its version and what it does, over the panels") {
            for (words in listOf("Evening recap", "by ana-r\u2003v1.0.0", "Gathers what each task did today into one evening note.")) {
                requireWordsIn(recap, words, whole = false)
            }
            settingsToTop()
            // Both read before the page scrolls, since a scroll moves the first one read; the panels may start under the foot.
            val books = requireVisible(By.res("community-section-runbook"), "the runbooks at the page's top").visibleBounds.top
            val panels = device.findObject(By.res("community-section-panel"))?.visibleBounds?.top
            requireThat(panels == null || books < panels, "The panels stand over the runbooks")
            settingsReveal(clock, "the shared panel")
        }
        settingsToTop()
        appearances("settings-community", recap, "the shared runbook")

        fact("One kind shows alone and All brings the rest back") {
            choose(By.res("community-kinds"), "Panels")
            requireSoon("The runbook still shows under Panels") { !exists(recap) }
            settingsReveal(clock, "the shared panel")
            settingsToTop()
            choose(By.res("community-kinds"), "All")
            settingsReveal(recap, "the shared runbook under All")
        }
        settingsToTop()
        val field = By.res("community-find")
        fact("The search keeps the rows that hold every word, and says when none does") {
            type(field, "tokyo clock")
            requireSoon("The runbook still shows for another item's words") { !exists(recap) }
            settingsReveal(clock, "the panel the words name")
            type(field, "abacus")
            requireWordsIn(By.res("community-none"), "Nothing shared matches “abacus”.")
            still("settings-community-none")
            requireVisible(field, "the search").text = ""
            settingsReveal(recap, "the shared runbook once the search is empty")
        }
        keyboardDownIfUp()
        pressWhenOn(By.res("community-add-lost-clock"))
        fact("An add the computer refuses says why on its row, and no card goes up") {
            requireWordsIn(By.res("community-error-lost-clock"), "Its files could not be fetched. Try again later.")
            keeps("shared.asks", "0")
        }

        home("offline")
        fact("Out of reach the rows stay, nothing can be added, and the project's pages still open") {
            settingsReveal(addRecap, "Add on the runbook")
            requireSoon("Add stayed on out of reach", OUT_OF_REACH_MS + REACH_MS) { device.findObject(addRecap)?.let { !control(it).isEnabled } == true }
            requireWordsIn(By.res("community-notice"), "Test Mac mini is out of reach, so nothing can be added now.")
            for (link in listOf("github", "discord", "x")) {
                requireThat(control(settingsReveal(By.res("community-$link"), "$link's Open")).isEnabled, "$link waits for the computer")
            }
        }
        still("settings-community-away")
        backInReach { home("online") }

        settingsToTop()
        pressWhenOn(addRecap)
        val card = By.res("card-title").text("Add Evening recap?")
        requireVisible(card, "the runbook's consent card", REACH_MS)
        requireThat(waitForGone(By.res("settings-sheet")), "Settings stayed over the card")
        waitForShownBodyRevealed()
        still("settings-community-card")
        keeps("shared.asks", "1")
        keeps("shared.added.evening-recap", "false")
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-action-add") }
        tap(By.res("card-action-add").enabled(true))
        requireThat(waitForGone(card, REACH_MS), "The consent card stayed after Add it")
        keeps("shared.added.evening-recap", "true")
    }

    /**
     * The approved plan for Community's tabs, "Yes, Find, Added and Mine on both apps": Added shows the runbook just added
     * over the one added before, whose newer version offers Update, asks once before each Remove, then says nothing is
     * added; Mine says how each made item stands, and Share starts the computer's own task, whose card asks before
     * anything is public.
     */
    private fun communityOwn() {
        val sides = By.res("community-sides")
        tap(By.res("settings-button"))
        pressRow("community")
        requireThat(segment(sides, "Find").chosen, "Community opens on Find")
        choose(sides, "Added")
        val recap = By.res("community-item-added-runbook-evening-recap")
        val remove = By.res("community-remove-added-runbook-evening-recap")
        requireWordsIn(recap, "version 1.0.0", whole = false)
        settingsReveal(By.res("community-update-added-runbook-standup-notes"), "Update on the runbook whose newer version is listed")
        settingsToTop()
        fact("The project's pages stay under Find") { requireThat(!exists(By.res("community-links")), "The links show under Added") }
        appearances("settings-community-added", recap, "the added runbook")
        pressWhenOn(remove)
        requireVisible(By.res("community-remove-keep"), "the question's Keep", 20_000).tapWhenStill()
        keeps("shared.added.evening-recap", "true")
        pressWhenOn(remove)
        requireVisible(By.res("community-remove-confirm"), "the question's Remove", 20_000).tapWhenStill()
        requireThat(waitForGone(recap, 20_000), "The added runbook never left the page")
        keeps("shared.added.evening-recap", "false")
        // The runbook this computer started with goes the same way, which leaves the side empty.
        pressWhenOn(By.res("community-remove-added-runbook-standup-notes"))
        requireVisible(By.res("community-remove-confirm"), "the second question's Remove", 20_000).tapWhenStill()
        requireThat(waitForGone(By.res("community-item-added-runbook-standup-notes"), 20_000), "The runbook added before never left the page")
        keeps("runbooks.standup-notes", null)
        requireWordsIn(By.res("community-empty-runbook"), "You added no runbooks yet.")
        still("settings-community-added-none")

        settingsToTop()
        choose(sides, "Mine")
        fact("Mine says how each item the person made stands") {
            for ((id, words) in listOf(
                "release-checklist" to "Shared as version 1.1.0, added 30 times.", "weekly-budget" to "Not shared.", "trip-planner" to "You took it back.",
                "garden-log" to "Its files are gone from your repository", "inbox-sweeper" to "Withdrawn from Community as harmful.",
            )) requireWordsIn(By.res("community-item-mine-runbook-$id"), words, whole = false)
        }
        settingsToTop()
        appearances("settings-community-mine", By.res("community-sides"), "Mine")
        val share = By.res("community-share-mine-runbook-weekly-budget")
        pressWhenOn(share)
        requireWordsIn(By.res("community-item-mine-runbook-weekly-budget"), "Being shared. A card asks you before anything is public.", whole = false)
        requireThat(waitForGone(share, 10_000), "Share stayed once its task was started")
        keeps("shared.sharing.weekly-budget", "share")
        still("settings-community-mine-sharing")
    }
}
