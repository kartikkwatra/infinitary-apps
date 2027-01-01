package com.getinfinitary.app.journeys

import android.graphics.Point
import android.graphics.Rect
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/**
 * The `cards-end` part (scripts/android-test-plan.ts), what the iPhone's `testCardEnd` checks. INF-20685, the captain:
 * "when i scroll a card down, when the scroll reaches near the bottom, there's a weird state where the UI doesn't look
 * quite right" and "if i just swipe really quickly which causes a big scroll momentum, and the scroll auto reaches the
 * end, the whole UI will "bounce" a bit".
 *
 * Data: a first mate's note several screens long whose one button comes after its words (`card-end`), beside a short
 * neighbour, read once with nothing under the top bar and once with a focused project's row there, which leaves and
 * returns with the bar. Completion, each time: wherever a slow scroll near the end rests, the top bar and the bottom row
 * are both back with the button whole, or both away; and a fast swipe into the end rests on it. Each step's problems are gathered and reported together.
 */
@RunWith(AndroidJUnit4::class)
class CardsEndJourney : CardLayoutJourney() {
    @Test fun cardRestsWholeAtItsEnd() {
        launchFresh()
        join()
        cardTitle(JOIN_NOTE)
        val title = home("card-end").getString("title")
        // "1 new" beside the pager leaves the smallest screens no room for the message box on its row, and there the bars
        // stay while a card is read (BOX_LEAST in HomeChrome.kt). Showing both cards clears it, each
        // once the home has marked it seen: a card left sooner stays new.
        for (shown in listOf(NEIGHBOUR, title)) {
            showCard(shown)
            home("seen-wait", body = shown)
        }
        if (!device.wait(Until.gone(By.res("card-new")), REACH_MS)) fail("A card still counts as new once both were shown\n${dump()}")
        val card = listed(title)
        waitForBody(card)
        val problems = cardEndProblems("no row under the bar", card).toMutableList()

        val north = home("project-filter-fixture").getJSONArray("projects").getJSONObject(0).getString("id")
        requireVisible(By.res("project-filter"), "Filter, once the computer has projects", REACH_MS)
        pickInFilter(north)
        requireVisible(By.res("focus-row"), "the focused project's row", REACH_MS)
        showCard(title)
        waitForBody(card)
        problems += cardEndProblems("a project's row under the bar", card)
        requireNoProblems(problems)
    }

    /** Every distance is the last line's from where it stands at the words' end, read first after flings into the end. */
    private fun cardEndProblems(step: String, card: Listed): List<String> {
        val problems = mutableListOf<String>()
        fun say(words: String) { problems += "$step: $words" }
        /**
         * Whether the top bar stands once the gesture's move is over. A leaving bar stays in the screen's tree while it
         * slides away and a returning one starts only after the words rest, so its answer has to hold for a second.
         */
        fun barBack(): Boolean {
            CardNodes.awaitSettled()
            var stands = device.hasObject(By.res("settings-button"))
            var since = SystemClock.uptimeMillis()
            check(CardNodes.waitUntil(10_000) {
                val now = device.hasObject(By.res("settings-button"))
                if (now != stands) { stands = now; since = SystemClock.uptimeMillis() }
                SystemClock.uptimeMillis() - since >= 1_000
            }) { "The top bar never stopped coming and going" }
            return stands
        }
        fun lastLine(): Int? = runCatching { device.findObject(By.textStartsWith(LAST_LINE))?.visibleBounds?.top }.getOrNull()
        // The bars' own return is no scroll `awaitSettled` waits for.
        fun restingLine(): Int? = runCatching { stableTarget(interval = 250, timeout = 5_000) { lastLine() } }.getOrNull()

        settle(card, up = true)
        if (!barBack()) return listOf("$step: the top bar never came back at the end\n${dump()}")
        val end = restingLine() ?: return listOf("$step: the last line is out of sight at the end\n${dump()}")
        fun left(line: Int?) = line?.let { (it - end) / density }
        fun nearEnd(): Boolean = left(lastLine())?.let { it < NEAR_END } ?: false
        /**
         * Drags slowly from the card's top until the bars have stepped aside, and answers whether they did. Near the top
         * they stand until the words have moved further than the bar's own room, and a swipe from there can stop short of
         * the end with the bars never gone, so only bars that were away first can be told to have come back.
         */
        fun stepsAside(x: Int, area: Rect): Boolean {
            settle(card, up = false)
            return (0 until 8).any { drag(x, area, area.height() / 4); !barBack() }
        }
        /** What a rest with the bars back must hold. */
        fun standsWhole(gesture: String) {
            val left = left(restingLine())
            if (left == null) say("$gesture brought the bars back with the last line out of sight")
            else if (abs(left) > 2f) say("$gesture brought the bars back $left dp short of the end")
            if (!device.wait(Until.hasObject(By.res("message-box")), 5_000)) say("$gesture brought the top bar back without the bottom row")
            if (!pressableTag(card, "note-done")) say("after $gesture the button is cut")
        }

        val area = scroller(frame(card) ?: return listOf("$step: no frame for ${card.title}\n${dump()}")).visibleBounds
        val x = area.left + dp(8f).toInt()
        // The row rides back in over about the last 80 dp; drags of 34 rest inside that stretch at least once. Each holds
        // still before the lift, so no fling moves the words after it.
        if (!stepsAside(x, area)) return problems + "$step: slow drags never moved the bars aside\n${dump()}"
        var ended = false
        for (attempt in 0 until 60) {
            drag(x, area, if (nearEnd()) dp(34f).toInt() else area.height() / 4)
            ended = barBack()
            if (ended) break
            val left = left(lastLine())
            if (left != null && left < 65f) say("a slow drag rested $left dp short of the end with the bars away")
        }
        if (ended) standsWhole("a slow drag") else say("slow drags never brought the bars back")
        picture("card-end $step slowly")

        if (!stepsAside(x, area)) return problems + "$step: slow drags never moved the bars aside again\n${dump()}"
        // The bars come back only at the end, so the first swipe after which they stand is the one that ran into it: a touch
        // after that one would put the words right and hide a slip.
        ended = false
        for (attempt in 0 until 12) {
            device.swipe(x, area.top + area.height() * 4 / 5, x, area.top + area.height() / 5, FAST_STEPS)
            ended = barBack()
            if (ended) break
        }
        if (ended) standsWhole("a fast swipe") else say("fast swipes never brought the bars back")
        picture("card-end $step fast")
        return problems
    }

    /** Holds still before the lift, so no fling moves the words after it. */
    private fun drag(x: Int, area: Rect, travel: Int) {
        val from = area.centerY() + travel / 2
        device.swipe(arrayOf(Point(x, from), Point(x, from - travel), Point(x, from - travel)), 40)
    }

    private companion object {
        /** About 25 ms, a flick hard enough that its fling runs a screen or more. */
        const val FAST_STEPS = 5

        /** In dp, further out than the 90 or so over which the row rides back in. */
        const val NEAR_END = 150f

        /** The home's `card-end-short` note, raised beside it. */
        const val NEIGHBOUR = "The tide table is up to date"

        /** Opens the last paragraph of the home's `card-end` note. */
        const val LAST_LINE = "The next survey leaves"
    }
}
