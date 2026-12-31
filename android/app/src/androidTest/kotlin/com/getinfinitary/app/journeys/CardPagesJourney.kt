package com.getinfinitary.app.journeys

import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.json.JSONObject
import org.junit.Assert.assertTrue
import java.util.regex.Pattern

/**
 * What the parts that go from card to card on Home share (`cards-merge` and `cards-stack`): the shown card's page, its
 * controls found inside that page, its back, its minus, and the pager's way to another card.
 */
abstract class CardPagesJourney : Journey() {
    /**
     * The id-named page of the shown card, `card-<id>`, read from the title it holds: it holds the card's bar and its
     * scroller, `card-scroll`, which every card shares as a name. The neighbours' edges sit beside the shown card, so
     * its controls are looked for inside this page, which keeps its name while the card scrolls.
     */
    protected fun pageOf(title: String): String {
        var node: UiObject2? = requireVisible(By.res("card-title").text(title), "the card titled $title").parent
        repeat(MOST_LEVELS) {
            val name = node?.resourceName
            if (name != null && name.startsWith("card-") && name !in LAYOUT_TAGS) return name
            node = node?.parent
        }
        throw AssertionError("The card titled $title sits in no card's column\n${dump()}")
    }

    /**
     * The card titled so, reached through the pager's chevrons. The pager is read afresh for each press: cards arriving
     * from the computer redraw it between a read and a press, which the harness's showCard does not survive. A card put
     * aside and shown again keeps the place it was read at, so a shown card with no title in view is read at its top
     * first, as showCard does (`CardNodes.toTop`).
     */
    protected fun pageTo(title: String) {
        val shown = By.res("card-title").text(title)
        repeat(MOST_PRESSES) {
            if (device.wait(Until.hasObject(shown), 1_500)) return
            if (!device.hasObject(By.res("card-title")) && CardNodes.toTop(device) && device.hasObject(shown)) return
            runCatching { device.findObject(By.res("card-pager"))?.children?.lastOrNull { it.isClickable }?.tapWhenStill() }
            CardNodes.awaitSettled()
        }
        if (!device.hasObject(shown)) throw AssertionError("The card titled $title never came to the stage\n${dump()}")
    }

    protected fun inCard(page: String, tag: String): BySelector = By.res(tag).hasAncestor(By.res(page))

    /**
     * Finds the line on the card's back, scrolling its thread up from the foot it opens at and then down: UiAutomator
     * reads only what is on the screen.
     */
    protected fun onTheBack(words: String, why: String): UiObject2 {
        val line = By.text(words).hasAncestor(By.res("card-back"))
        waitFor(line, 2_000)?.let { return it }
        for (direction in listOf(Direction.UP, Direction.DOWN)) {
            for (step in 0 until MOST_SCROLLS) {
                device.findObject(line)?.let { return it }
                val thread = device.findObject(By.res("card-thread")) ?: break
                if (!thread.scroll(direction, 0.5f)) break
            }
        }
        return requireVisible(line, why, 2_000)
    }

    /**
     * Finds what matches, scrolling the shown card down and then up until its middle, where a press lands, is on the card
     * (`onCard`): UiAutomator reads only what is on the screen. The swipe runs down the card's own edge, outside the body's
     * WebView, whose range input moves to wherever a touch lands, and a scroll counts only when the words on the card moved.
     */
    protected fun reveal(selector: BySelector, why: String, timeout: Long = 2_000): UiObject2 {
        waitFor(selector, timeout)
        for (direction in listOf(Direction.DOWN, Direction.UP)) {
            for (step in 0 until MOST_SCROLLS) {
                onCard(selector)?.let { return it }
                if (!scrollCard(direction)) break
            }
        }
        return eventually("Never showed inside the shown card: $why", 2_000) { onCard(selector) }
    }

    /**
     * The match whose middle lies inside the shown card's scroller, or for a match outside the scroller, such as the
     * minus on the bar that stays above it, inside the card's page. Compose widens a control's bounds to its minimum
     * touch target past the scroller's clip, so a choice just under the card's foot reads as shown, a few pixels tall
     * and wholly below the scroller; UiAutomator then leaves those bounds untrimmed, and a press at their middle lands on
     * the pager under the card.
     */
    private fun onCard(selector: BySelector): UiObject2? = runCatching {
        val scroller = shownColumn() ?: return null
        val scrolled = scroller.findObjects(selector)
        scrolled.firstOrNull { middleIn(it, scroller) }
            ?: scroller.parent?.let { page -> page.findObjects(selector).firstOrNull { it !in scrolled && middleIn(it, page) } }
    }.getOrNull()

    private fun middleIn(node: UiObject2, area: UiObject2): Boolean {
        val bounds = node.visibleBounds
        return !bounds.isEmpty && area.visibleBounds.contains(bounds.centerX(), bounds.centerY())
    }

    protected fun scrollCard(direction: Direction): Boolean {
        if (!CardNodes.canScroll(instrumentation, forward = direction == Direction.DOWN)) return false
        val column = shownColumn() ?: return false
        val bounds = column.visibleBounds
        val before = shownWords(column)
        val x = bounds.left + dp(6)
        val low = bounds.top + bounds.height() * 3 / 4
        val high = bounds.top + bounds.height() / 4
        if (direction == Direction.DOWN) device.swipe(x, low, x, high, 60) else device.swipe(x, high, x, low, 60)
        CardNodes.awaitSettled()
        return shownWords(shownColumn() ?: return false) != before
    }

    /**
     * The shown card's own column: the widest scroll view on the row. It is read by its class, since a column whose
     * content still fits, such as one whose body has not drawn, reads as not scrollable.
     */
    private fun shownColumn(): UiObject2? = runCatching {
        device.findObject(By.res("card-row"))?.findObjects(By.clazz("android.widget.ScrollView"))
            ?.filter { it.resourceName != "card-row" }
            ?.maxByOrNull { it.visibleBounds.width() }
    }.getOrNull()

    private fun shownWords(column: UiObject2): List<String> = runCatching {
        column.findObjects(By.text(ANY_WORDS)).map { "${it.text}@${it.visibleBounds.top}" }
    }.getOrDefault(emptyList())

    protected fun dp(value: Int): Int = (value * instrumentation.targetContext.resources.displayMetrics.density).toInt()

    protected fun control(page: String, tag: String, what: String): UiObject2 {
        waitForShownBodyRevealed(page = page)
        val selector = inCard(page, tag).enabled(true)
        return withLatest(what, find = { reveal(selector, what, WAIT_MS) }) { it.whenStill(pixels = true) }
    }

    protected fun putAside(page: String, title: String) {
        reveal(inCard(page, "card-aside"), "the minus on $title").tapWhenStill()
        assertTrue("The minus left $title on Home\n${dump()}", leftHome(page))
    }

    /**
     * Whether the card's page, `card-<id>`, left the row. The title is no witness: it scrolls with the card, so a card
     * scrolled to its foot shows no title while it stays, and a press that missed would read as one that took.
     */
    protected fun leftHome(page: String): Boolean = waitForGone(By.res(page))

    /** A control's words: Compose reports a button's words on the text drawn inside it, not on the button. */
    protected fun label(control: UiObject2): String? =
        control.text?.takeIf { it.isNotEmpty() } ?: control.findObject(By.text(ANY_WORDS))?.text

    /** Asks the home until its answer passes `check`, failing with the last answer. */
    protected fun homeUntil(command: String, why: String, method: String = "POST", body: String? = null, check: (JSONObject) -> Boolean): JSONObject {
        val said = CardNodes.observe(WAIT_MS, { home(command, method, body) }, until = check)
        if (!check(said)) throw AssertionError("$why: $said")
        return said
    }

    protected companion object {
        /** A card's body loads its WebView page first, as the iPhone's 20-second wait allows. */
        const val BODY_MS = 20_000L
        const val MOST_SCROLLS = 12
        private const val MOST_LEVELS = 4
        /** Tags that start like a card's id but name the pager and the scroller every card holds (HomeScreen.kt). */
        private val LAYOUT_TAGS = setOf("card-row", "card-scroll")
        private const val MOST_PRESSES = 16
        private val ANY_WORDS: Pattern = Pattern.compile(".+", Pattern.DOTALL)
    }
}
