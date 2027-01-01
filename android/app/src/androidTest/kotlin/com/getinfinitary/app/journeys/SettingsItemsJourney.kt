package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `settings-items` part (scripts/android-test-plan.ts), what the iPhone's `testSettingsItems` checks. INF-19745's
 * approved plan, part phone-pages: Find opens on Newest and takes another order, each panel shows its picture or its name
 * in its place, and an item opens on its own page with what is in it, Report and what else its author shares. A computer
 * too old to answer says so in place of what is in it.
 *
 * Data: the `settings-community` part's public list, whose panels hold pictures but one, on a home that then restarts as
 * one that answers no item pages (`community-older-home`).
 * Completion: every page shows its own item's contents, and the older home's says to update it in their place.
 * Resources: this part's own emulator and test home; no account, sign-in or signing material.
 */
@RunWith(AndroidJUnit4::class)
class SettingsItemsJourney : SettingsJourney() {
    @Test fun opensWhatPeopleShareOnItsOwnPage() {
        launchFresh()
        join()
        tap(By.res("settings-button"))
        pressRow("community")
        val recap = By.res("community-item-evening-recap")
        val notes = By.res("community-item-standup-notes")
        val order = By.res("community-order")
        val back = By.res("settings-back")
        val name = By.res("phone-settings-page-name")
        fact("Find opens on Newest, and each order puts its own first") {
            for ((choice, words, inOrder) in listOf(
                Triple(null, "Newest", recap to notes), Triple("added", "Most added", notes to recap),
                Triple("updated", "Recently updated", recap to notes), Triple("newest", "Newest", recap to notes),
            )) {
                settingsToTop()
                choice?.let {
                    pressWhenOn(order)
                    requireVisible(By.res("community-order-$it"), "$words in the menu").tapWhenStill()
                }
                requireWordsIn(order, words)
                fun top(of: BySelector) = runCatching { device.findObject(of)?.visibleBounds?.top }.getOrNull()
                requireSoon("$words is not the order of the runbooks") {
                    val first = top(inOrder.first)
                    val second = top(inOrder.second)
                    // The later one may start under the foot of a small screen, never over the first.
                    first != null && (second == null || first < second)
                }
                if (choice == "added") still("settings-community-most-added")
            }
        }

        settingsReveal(By.res("community-add-tokyo-clock"), "the shared panel's Add")
        still("settings-community-panels")
        pressWhenOn(By.res("community-item-tokyo-clock"))
        val drawn = By.res("community-picture-tokyo-clock")
        fact("A panel's page shows its picture, its adds and what it reaches") {
            requireWordsIn(name, "Tokyo clock")
            requireThat(requireVisible(drawn, "the panel's picture", 20_000).contentDescription == "Picture of Tokyo clock", "The picture is not named")
            requireWordsIn(By.res("community-picture-caption"), "Made-up data, as this panel draws it.")
            requireWordsIn(By.res("community-item-adds"), "1,200 adds")
            settingsReveal(By.res("community-says-reads"), "what the panel reads")
            requireWordsIn(back, "Find", whole = false)
        }
        settingsToTop()
        appearances("settings-community-panel", drawn, "the panel's picture")
        pressWhenOn(back)

        pressWhenOn(By.res("community-item-lost-clock"))
        fact("A panel with no picture shows its name, and files that cannot be fetched offer another try") {
            requireWordsIn(name, "World clocks")
            requireWordsIn(By.res("community-item-notice"), "Its files could not be fetched. Try again later.")
            settingsReveal(By.res("community-item-retry"), "Try again")
            requireThat(!exists(By.res("community-picture-lost-clock")), "A picture shows for a panel that has none")
        }
        still("settings-community-panel-plain")
        pressWhenOn(back)

        settingsToTop()
        pressWhenOn(recap)
        fact("A runbook's page says when it is used") {
            requireWordsIn(name, "Evening recap")
            requireWordsIn(By.res("community-says-guide"), "When the day's tasks are done.", whole = false)
        }
        settingsToTop()
        appearances("settings-community-item", name, "the runbook's page")
        val skill = By.res("community-file-skills/write-recap/SKILL.md")
        fact("Its skill opens as text, and Back returns to the page") {
            requireWordsIn(skill, "Write the evening note from the day's tasks.", whole = false)
            pressWhenOn(skill)
            requireWordsIn(By.res("community-file-text"), "List what moved today, then what waits for an answer.", whole = false)
            requireWordsIn(back, "Evening recap", whole = false)
            still("settings-community-file")
            pressWhenOn(back)
            requireWordsIn(name, "Evening recap")
        }
        fact("Report and what else its author shares stand at the page's foot") {
            requireWordsIn(By.res("community-says-versions"), "1.0.0", whole = false)
            settingsReveal(By.res("community-report"), "Report")
            settingsReveal(By.res("community-open-tokyo-clock"), "the author's panel")
            still("settings-community-item-foot")
            pressWhenOn(By.res("community-open-tokyo-clock"))
            requireWordsIn(name, "Tokyo clock")
            requireWordsIn(back, "Find", whole = false)
        }
        pressWhenOn(back)

        backInReach { home("community-older-home") }
        settingsToTop()
        pressWhenOn(recap)
        fact("A computer too old to answer says so in place of what is in the item") {
            requireWordsIn(By.res("community-item-notice"), "Update Infinitary on Test Mac mini to see what is in it.")
            requireThat(!exists(By.res("community-part-inside")), "What is in it shows from a computer that cannot answer")
        }
        still("settings-community-item-older")
        pressWhenOn(back)
        requireEveryFact()
    }
}
