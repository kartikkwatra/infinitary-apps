package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.regex.Pattern

/**
 * The `cards-stack` part (scripts/android-test-plan.ts), what the iPhone's `testCardStack` checks: an asked line folds and
 * opens, and names the card a reply or a choice came from, opening it live or past; a held card is never a page until it
 * is released, and a reply under it keeps it on the stage; a card read elsewhere leaves this phone's place, and a card
 * read here is marked seen on the computer; the chevrons go round past either end; an ended card's thread says what ended
 * it and its Close takes it off the stack; a closed card gives way to the card after it; and a thread read a dropped
 * connection failed leaves no out-of-reach words once the computer is back in reach.
 *
 * Data: the disposable test home's asked card and the cards a reply and a choice came from, a held card with its ready
 * witness, the shared-seen pair, three and four first mate cards, and two ended cards.
 * Completion: the computer records each choice, ending and seen mark the phone made, and the phone is back in reach
 * with changes on.
 */
@RunWith(AndroidJUnit4::class)
class CardsStackJourney : CardPagesJourney() {
    // One test: the join link works once, so every step reads the one home the first step joined.
    @Test fun cardStack() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        askedLine()
        onlyAReleasedCardIsAPage()
        seenElsewhereAndHere()
        chevronsGoRound()
        endedCardCloses("ended-card")
        endedCardCloses("task-ended-card")
        closedCardGivesWayToTheNext()
        threadReadAcrossDrop()
    }

    /**
     * INF-1610: a card about the person's message names it under its title, and INF-1963: the bubble opens and folds on
     * its own press. Issue #618: a card made from a reply or a choice names the card it came from, and a press on that
     * line opens it, as a live card on the row or, once closed, as a past card.
     */
    private fun askedLine() {
        val title = home("asked-card").getString("title")
        pageTo(title)
        val page = pageOf(title)
        val line = reveal(inCard(page, "card-asked"), "the asked line under the card's title")
        val label = requireVisible(inCard(page, "card-asked-label"), "who asked and when").text.orEmpty()
        assertTrue(label, label.startsWith("You asked\u2003"))
        val folded = line.visibleBounds.height()
        picture("card-asked-folded")
        requireVisible(inCard(page, "card-asked-toggle"), "the folded bubble").tapWhenStill()
        eventually("The bubble opens the whole message\n${dump()}") {
            device.findObject(inCard(page, "card-asked"))?.takeIf { it.visibleBounds.height() > folded * 2 }
        }
        picture("card-asked-open")
        requireVisible(inCard(page, "card-asked-toggle"), "the open bubble").tapWhenStill()
        eventually("The bubble folds again\n${dump()}") {
            device.findObject(inCard(page, "card-asked"))?.takeIf { kotlin.math.abs(it.visibleBounds.height() - folded) <= 2 }
        }
        putAside(page, title)

        val origins = home("asked-origin-cards")
        val replyTitle = origins.getString("replyTitle")
        val openSource = origins.getString("openSourceTitle")
        val choseTitle = origins.getString("choseTitle")
        val closedSource = origins.getString("closedSourceTitle")
        pageTo(replyTitle)
        val replied = requireVisible(inCard(pageOf(replyTitle), "card-asked-label"), "the line naming the card replied on")
        assertTrue(replied.text, replied.text.orEmpty().startsWith("You replied on “$openSource”\u2003"))
        picture("card-asked-replied")
        replied.tapWhenStill()
        cardTitle(openSource)
        picture("card-asked-replied-opened-live")
        putAside(pageOf(openSource), openSource)
        pageTo(replyTitle)
        putAside(pageOf(replyTitle), replyTitle)

        pageTo(choseTitle)
        val chose = requireVisible(inCard(pageOf(choseTitle), "card-asked-label"), "the line naming the card chosen on")
        assertTrue(chose.text, chose.text.orEmpty().startsWith("You chose on “$closedSource”\u2003"))
        // INF-17766: Android's whitespace pattern takes the gap between two facts and the JVM's does not, so only a device
        // shows that the folded line keeps it.
        val chosen = requireVisible(inCard(pageOf(choseTitle), "card-asked-toggle"), "the choice and what was written with it")
        assertEquals("File the picked improvements\u2003start them later, not now", chosen.text)
        chose.tapWhenStill()
        cardTitle(closedSource)
        requireVisible(By.res("past-ending"), "the closed source card standing alone as a past card")
        picture("card-asked-chose-opened-past")
        tap(By.res("card-aside"))
        cardTitle(choseTitle)
        putAside(pageOf(choseTitle), choseTitle)
    }

    private fun onlyAReleasedCardIsAPage() {
        val fixture = home("held-card-fixture")
        val held = fixture.getString("held")
        val ready = fixture.getString("ready")
        pageTo(ready)
        picture("card-readiness-waiting-with-ready-sibling")
        // A stage of one card draws no pager, so a held card that became a page would draw one.
        requireAbsent(By.res("card-pager"), "A held card is not a page")
        requireAbsent(By.res("card-title").text(held), "A held card is not on the stage")
        putAside(pageOf(ready), ready)
        requireVisible(By.res("crew-scene"), "the crew on the empty stage")
        requireAbsent(By.res("card-pager"), "Only the held card remains, so the stage and pager are empty")
        requireAbsent(By.res("card-title"), "Only the held card remains, so the stage and pager are empty")
        picture("card-readiness-waiting")

        home("release-held-card")
        cardTitle(held)
        seeText(HELD_WORDS, BODY_MS)
        requireAbsent(By.res("card-pager"), "The released card is the stage's one page")
        picture("card-readiness-released")
        home("replied-under-card")
        seeText(ANSWERING_WORDS, BODY_MS)
        cardTitle(held)
        requireAbsent(By.res("card-pager"), "A reply leaves its card the stage's one page")
        picture("card-readiness-replied-under")
        home("release-held-card")
        seeText(HELD_WORDS, BODY_MS)
        val page = pageOf(held)
        control(page, "card-action-keep", "Keep").tapWhenStill()
        assertTrue("Keep left the card on Home\n${dump()}", leftHome(page))
        homeUntil("readiness-state", "The home accepted the released card's choice", method = "GET") {
            it.optJSONObject("card")?.optJSONObject("ending")?.optString("actionId") == "keep"
        }
        requireAbsent(By.res("change-notice"), "The released card's choice was not refused")
    }

    private fun seenElsewhereAndHere() {
        val fixture = home("shared-seen-fixture")
        val leader = fixture.getString("leader")
        val target = fixture.getString("target")
        pageTo(leader)
        home("shared-seen-mark")
        cardTitle(leader)
        picture("shared-seen-read-elsewhere")
        home("shared-seen-answer")
        pageTo(target)
        val read = home("shared-seen-wait")
        assertTrue("The phone's reading reached the computer: $read", read.getJSONObject("card").getBoolean("currentUpdateSeen"))
        waitForRow(target) { place() == "2 of 2" }
        picture("shared-seen-phone-read")
    }

    private fun chevronsGoRound() {
        val titles = strings(home("pager-ring-fixture").getJSONArray("titles"))
        assertEquals("The ring holds three cards: $titles", 3, titles.size)
        pageTo(titles[0])
        waitForRow(titles[0]) { place() == "1 of 3" }
        chevron(next = true)
        waitForRow(titles[1]) { place() == "2 of 3" }
        chevron(next = true)
        waitForRow(titles[2]) { place() == "3 of 3" }
        picture("pager-ring-last")
        chevron(next = true)
        waitForRow(titles[0]) { place() == "1 of 3" }
        chevron(next = false)
        waitForRow(titles[2]) { place() == "3 of 3" }
    }

    private fun endedCardCloses(ended: String) {
        val fixture = home("$ended-fixture")
        val id = fixture.getString("id")
        val title = fixture.getString("title")
        pageTo(title)
        val page = pageOf(title)
        assertEquals("The ended card's one button\n${dump()}", fixture.getString("close"),
            label(reveal(inCard(page, "note-done"), "the ended card's Close")))
        requireAbsent(inCard(page, "card-action-build"), "An ended card keeps none of its choices")
        control(page, "thread-cue", "the ended card's latest line on its face").tapWhenStill()
        requireVisible(By.res("card-back"), "the ended card's back")
        onTheBack(fixture.getString("line"), "the line saying what ended the card")
        picture("$ended-thread")
        tap(By.res("thread-return"))
        assertTrue("Card left the ended card's back drawn\n${dump()}", waitForGone(By.res("card-back")))
        picture(ended)
        control(page, "note-done", "the ended card's Close").tapWhenStill()
        assertTrue("Close left the ended card on Home\n${dump()}", leftHome(page))
        homeUntil("ended-card-state", "Close took the ended card off the stack", body = JSONObject().put("id", id).toString()) {
            !it.optBoolean("ended", true) && !it.optBoolean("open", true)
        }
    }

    private fun closedCardGivesWayToTheNext() {
        val titles = strings(home("next-card-fixture").getJSONArray("titles"))
        assertEquals("The fixture raises four cards: $titles", 4, titles.size)
        for (title in titles) {
            pageTo(title)
            home("seen-wait", body = title)
        }
        pageTo(titles[1])
        val closing = pageOf(titles[1])
        home("close-titled", body = titles[1])
        assertTrue("The closed card stayed on Home\n${dump()}", leftHome(closing))
        waitForRow(titles[2]) { place() == "2 of 3" }
        picture("next-after-middle-close")
    }

    private fun threadReadAcrossDrop() {
        val title = requireVisible(By.res("card-title"), "a card on the stage").text.orEmpty()
        val page = pageOf(title)
        toCardEnd()
        requireVisible(inCard(page, "card-reply"), "the reply row at the card's end")
        requireAbsent(By.res("changes-off"), "No out-of-reach words on the card before the connection drops")
        // The shown reach keeps In reach through its grace after the last word heard (PhoneSession.PATIENCE_MS), and
        // only a return from Out of reach reads the shown card's thread again, so each drop lasts until the reach line
        // says Out of reach.
        home("hold-card-action", body = THREAD_HOLD)
        home("offline")
        requireVisible(By.res("reach-line"), "the reach line saying out of reach", OUT_OF_REACH_WAIT_MS)
        home("online")
        backInReach()
        home("card-action-held")
        // The connection ends while that thread read is out, so the phone fails it.
        home("offline")
        home("release-card-action")
        home("hold-card-action", body = THREAD_HOLD)
        requireVisible(By.res("reach-line"), "the reach line saying out of reach", OUT_OF_REACH_WAIT_MS)
        reveal(inCard(page, "changes-off"), "the card's out-of-reach words while the computer is away")
        home("online")
        backInReach()
        home("card-action-held")
        home("release-card-action")
        toCardEnd()
        requireVisible(inCard(page, "card-reply"), "the reply row at the card's end, back in reach")
        assertTrue("The card kept its out-of-reach words once back in reach\n${dump()}", waitForGone(By.res("changes-off")))
        picture("card-thread-read-across-drop")
        requireAbsent(By.res("changes-off"), "A thread read the drop failed leaves no out-of-reach words once in reach")
    }

    /** The card scrolled to its end, so the reply row and the words under it are on the screen when they are drawn. */
    private fun toCardEnd() {
        repeat(MOST_SCROLLS) { if (!scrollCard(Direction.DOWN)) return }
    }

    private fun strings(values: JSONArray): List<String> = (0 until values.length()).map { values.getString(it) }

    /** The computer is in reach once the reach line goes: it shows while out of reach, reaching or catching up. */
    private fun backInReach() {
        assertTrue("The computer never came back in reach\n${dump()}", waitForGone(By.res("reach-line"), BACK_IN_REACH_MS))
    }

    /** The pager's "N of M", read fresh. */
    private fun place(): String? =
        runCatching { device.findObject(By.res("card-pager"))?.findObject(By.text(Pattern.compile("\\d+ of \\d+")))?.text }.getOrNull()

    private fun chevron(next: Boolean) {
        // The count between them opens the stack's menu, a press of its own.
        val chevrons = requireVisible(By.res("card-pager"), "the pager").children.filter { it.isClickable && it.resourceName != "card-pager-count" }
        assertEquals("The pager has its two chevrons\n${dump()}", 2, chevrons.size)
        (if (next) chevrons.last() else chevrons.first()).tapWhenStill()
    }

    private companion object {
        /** The held card's body, and its body while its author answers (tests/helpers/phoneHome.ts, "held-card-fixture"). */
        const val HELD_WORDS = "The harbour survey is ready for your choice."
        const val ANSWERING_WORDS = "The surveyor is answering your harbour question."
        const val THREAD_HOLD = """{"channel":"inf:cards:thread"}"""
        const val OUT_OF_REACH_WAIT_MS = 40_000L
        /** The redial's longest wait, 14 seconds, its 10-second dial and the catch-up after it. */
        const val BACK_IN_REACH_MS = 40_000L
    }
}
