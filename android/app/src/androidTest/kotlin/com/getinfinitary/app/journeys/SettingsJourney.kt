package com.getinfinitary.app.journeys

import android.view.inspector.WindowInspector
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiObject2
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.regex.Pattern

/**
 * What the parts on the computer's own Settings pages share (`settings-pages`, `settings-community` and
 * `settings-items`): opening a page from the list, reading and pressing what it shows, and what the computer holds afterwards (`settings-state`).
 */
abstract class SettingsJourney : TalkJourney() {
    /**
     * Runs `restart` on the test home and waits until the phone has reached the home it starts, as TalkDraftsJourney's
     * switchHome does: a switch's check then waits on the page alone, never on the phone's redial.
     */
    protected fun backInReach(restart: () -> Unit) {
        val before = readings().getInt("connections")
        restart()
        requireSoon("The phone never reached the test home again", OUT_OF_REACH_MS + REACH_MS) { readings().getInt("connections") > before }
    }

    protected fun rowSays(name: String, words: String) = fact("The $name row says \"$words\"") {
        requireSoon("The $name row reads \"${wordsIn(device.findObject(By.res("settings-$name")))}\"", 20_000) {
            words in wordsIn(settingsReveal(By.res("settings-$name"), "the $name row"))
        }
    }

    protected fun requireWordsIn(selector: BySelector, words: String, whole: Boolean = true) {
        requireSoon("$selector reads \"${runCatching { wordsIn(device.findObject(selector)) }.getOrDefault("")}\", not \"$words\"", 20_000) {
            val said = wordsIn(settingsReveal(selector, "$selector"))
            if (whole) said == words else words in said
        }
    }

    // Compose reports a selected radio button as checked, a selected tab as selected.
    protected val UiObject2.chosen get() = isChecked || isSelected

    /**
     * A choice of a segmented control by its words. A chosen segment reads as not clickable, so the segment is found by its
     * own tag, never by walking up to a clickable node.
     */
    protected fun segment(control: BySelector, words: String): UiObject2 {
        val choices = requireVisible(By.copy(control).hasDescendant(By.text(words)), "$words in $control")
        return choices.findObject(By.res(Pattern.compile(Pattern.quote(choices.resourceName) + "-.+")).hasDescendant(By.text(words)))
            ?: throw AssertionError("$words in $control has no segment of its own\n${dump()}")
    }

    protected fun choose(control: BySelector, words: String) {
        settingsReveal(control, "$control")
        requireSoon("$words in $control never took input", 20_000) { segment(control, words).isEnabled }
        segment(control, words).tapWhenStill()
        requireSoon("$words never became the choice in $control", 20_000) { segment(control, words).chosen }
    }

    protected fun pressRow(name: String) {
        settingsToTop()
        pressWhenOn(By.res("settings-$name"))
        requireVisible(By.res("settings-back"), "the $name page", 20_000)
    }

    /** Presses something once it shows and takes input. */
    protected fun pressWhenOn(selector: BySelector) {
        settingsReveal(selector, "$selector", 20_000)
        requireSoon("$selector never took input", 20_000) { device.findObject(selector)?.let { control(it).isEnabled } == true }
        device.findObject(selector).tapWhenStill()
    }

    /** What the computer holds at a dotted path of `settings-state`, null for nothing there, read once the page showed the change. */
    protected fun keeps(path: String, expected: String?) {
        var kept: String? = null
        val same = soon(20_000) {
            var value: Any? = home("settings-state", method = "GET")
            for (part in path.split(".")) value = (value as? JSONObject)?.opt(part)
            kept = when (value) {
                is Double -> if (value == Math.rint(value)) value.toLong().toString() else value.toString()
                else -> value?.toString()
            }
            kept == expected
        }
        requireThat(same, "The computer keeps $path = $kept, not $expected")
    }

    // A page's nodes are found once it is laid out, which on an emulator drawing in software can be a frame or more
    // before the screen shows it: a picture taken then caught the page it left. Each picture waits until every window
    // of the app has handed the display a frame drawn after this point.
    protected fun still(name: String) {
        val committed = CountDownLatch(1)
        instrumentation.runOnMainSync {
            val windows = WindowInspector.getGlobalWindowViews()
            val left = AtomicInteger(windows.size)
            for (window in windows) {
                window.viewTreeObserver.registerFrameCommitCallback { if (left.decrementAndGet() == 0) committed.countDown() }
                window.invalidate()
            }
        }
        requireThat(committed.await(WAIT_MS, TimeUnit.MILLISECONDS), "The app never drew a frame for $name")
        picture(name)
    }
}
