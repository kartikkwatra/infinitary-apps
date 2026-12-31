package com.getinfinitary.app.journeys

import android.graphics.Point
import android.graphics.Rect
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiObject2
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.regex.Pattern

/**
 * The `cards-merge` part (scripts/android-test-plan.ts), what the iPhone's `testMergeCard` checks: a press on a task
 * whose card waits shows that card on Home; a crewmate's revised merge card opens with its summary since the version
 * the captain saw, above the story, shows its task key, its thread on its back, its status line above its Merge, keeps typed words through Put aside,
 * which minimizes it on the computer, and sends the words with a choice; it shows the steps only the person can take
 * before the crew's, why only the person can, its risk sheet, its revised line and the writer of another task's line;
 * putting an answer aside never answers it, while the record's Done and the note's own Done, shown at the tap, do; hiding a question's record never ends it and
 * Decline ends it as answered, shown at the tap; and a merge card about a contributor's pull request names its author and
 * asks before a second careful review.
 *
 * Data: the disposable test home's merge card with its revision and thread, two answer notes, a first mate question, and
 * the contributor's merge card, short and long.
 * Completion: the computer records each choice and ending the phone made.
 */
@RunWith(AndroidJUnit4::class)
class CardsMergeJourney : CardPagesJourney() {
    // One test: the join link works once, so every step reads the one home the first step joined.
    @Test fun mergeCard() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        mergeCardFromItsRow()
        answerPutAsideThenDone()
        questionHiddenThenDeclined()
        theirPullRequest()
    }

    /**
     * INF-16705's approved plan, part 1, what the iPhone's `verifyTheirPullRequest` checks: the head of a merge card about
     * a contributor's pull request names its author, GitHub's longest handle at 39 characters, on its first line under
     * the bar, whose minus can still be pressed, its status line reads Review passed and Careful rigor, and Review carefully asks first since the author's own Careful record covers the version; Cancel
     * brings the choices back and sends nothing.
     * Part 2 of the plan: the story the author's own Infinitary wrote opens from its fold with the line saying the
     * words are unchecked and the author's pictures from the computer's own copies.
     */
    private fun theirPullRequest() {
        val fixture = home("their-card")
        val title = fixture.getString("title")
        val handle = fixture.getString("handle")
        showCard(title)
        cardTitle(title)
        val page = pageOf(title)
        val chip = requireVisible(inCard(page, "card-theirs"), "the chip naming whose pull request it is")
        assertTrue("The chip names the author\n${dump()}", chip.contentDescription.startsWith("@$handle's pull request"))
        val minus = requireVisible(inCard(page, "card-aside"), "the card's minus")
        assertTrue("The chip sits under the bar, clear of its controls\n${dump()}", chip.visibleBounds.top >= minus.visibleBounds.bottom)
        picture("their-pull-request-bar")
        // The author's own Careful record fills the status line as a careful review of the captain's own would.
        val line = statusLineAbove(page, "card-action-review-carefully")
        // The Review cell reads out its rest words, which say the author's record passed review, in place of its two words.
        val review = By.text(Pattern.compile("(?is).*\\breview passed\\b.*"))
        assertTrue("The status line reads Review passed\n${dump()}", line.findObject(review) != null)
        assertTrue("The status line reads Careful rigor\n${dump()}", line.findObject(By.textContains("Careful")) != null)
        picture("their-pull-request-status-line")
        val tall = requireVisible(By.res("card-action-review-carefully"), "Review carefully").visibleBounds.height()
        tap(By.res("card-action-review-carefully"))
        requireVisible(By.res("card-careful-cancel"), "the question's Cancel")
        requireVisible(
            By.text("@$handle's own Infinitary record says this version already passed a careful review. Review it carefully again anyway?"),
            "the question naming the author's record",
        )
        // Both buttons are one line in the same style as the choice they follow, so a shorter one is cut off by the card.
        val whole = CardNodes.waitUntil(WAIT_MS) {
            listOf("card-careful-cancel", "card-careful-confirm").all { placeOf(By.res(it))?.let { place -> place.height() >= tall } == true }
        }
        assertTrue("The question opens with both of its buttons whole\n${dump()}", whole)
        picture("their-pull-request-confirm")
        tap(By.res("card-careful-cancel"))
        requireVisible(By.res("card-action-review-carefully"), "the choices back after Cancel")
        requireAbsent(By.res("card-careful-cancel"), "Cancel sends nothing and the question goes")
        theirOwnStory(handle)
        questionShortOfTheEnd(tall)
    }

    private fun theirOwnStory(handle: String) {
        val story = By.textContains("@$handle's own story")
        val theirs = By.textContains("The footer cut its last word on narrow windows")
        reveal(story, "the fold holding the author's own story")
        requireAbsent(theirs, "The author's story starts closed")
        picture("their-own-story-closed")
        tap(story)
        reveal(theirs, "the author's Why")
        requireVisible(By.textContains("The app has not checked them."), "the line saying the words are unchecked")
        picture("their-own-story-open")
        // The pair is drawn as one picture only once both of the computer's copies load.
        val pair = {
            CardNodes.read(instrumentation).firstOrNull { it.description.endsWith("Before and After") || it.text.endsWith("Before and After") }?.bounds
        }
        assertTrue("The author's pictures draw as one\n${dump()}", CardNodes.waitUntil(20_000) { pair() != null })
        assertTrue("The author's pictures come into view\n${dump()}", CardNodes.reveal(device, pair) != null)
        picture("their-own-story-pictures")
    }

    /**
     * INF-16705's approved plan, part 1, Review carefully "should display a confirmation", which opens with its buttons
     * in view wherever the captain stopped reading. Data: the home's `their-long-card`, longer than a phone's room.
     * Reading it steps the top bar and the bottom row aside (docs/android/reading-nearly-full-screen.md); let go just
     * short of its end, where the row is part way back in, the card goes on to its end and both come back, and the
     * question's buttons must stand whole above the row.
     */
    private fun questionShortOfTheEnd(tall: Int) {
        val title = home("their-long-card").getString("title")
        showCard(title)
        cardTitle(title)
        waitForShownBodyRevealed(page = pageOf(title))
        val careful = By.res("card-action-review-carefully")
        val area = requireVisible(By.res("card-scroll"), "the long card's scroller").visibleBounds
        fun read(by: Int) {
            val from = area.centerY() + by / 2
            device.swipe(arrayOf(Point(area.centerX(), from), Point(area.centerX(), from - by), Point(area.centerX(), from - by)), 60)
            CardNodes.awaitSettled()
        }
        // Read to the card's last button: a small screen puts Review carefully on a row of its own above it, a row further
        // from the end.
        val last = By.res("card-action-merge")
        for (step in 0 until 40) {
            if (placeOf(last)?.let { it.height() >= tall } == true) break
            read(dp(60))
        }
        // The row rides in over about 100 dp of the card's last scroll, so this lets go with it part way in.
        read(dp(48))
        requireVisible(By.res("settings-button"), "the top bar, back once the card let go near its end has gone on to it")
        picture("their-pull-request-short-of-the-end")
        tap(careful)
        val clear = CardNodes.waitUntil(WAIT_MS) {
            val row = placeOf(By.res("message-box"))
            row != null && listOf("card-careful-cancel", "card-careful-confirm").all {
                placeOf(By.res(it))?.let { place -> place.height() >= tall && place.bottom <= row.top } == true
            }
        }
        assertTrue("The question's buttons open whole above the bottom row\n${dump()}", clear)
        picture("their-pull-request-short-of-the-end-confirm")
        tap(By.res("card-careful-cancel"))
        assertTrue("Cancel left the long card's question up\n${dump()}", waitForGone(By.res("card-careful-cancel")))
    }

    private fun mergeCardFromItsRow() {
        val fixture = home("merge-card")
        val title = fixture.getString("title")
        val words = fixture.getString("words")
        val taskId = fixture.getString("taskId")
        tab("tasks")
        val rowTop = requireVisible(By.res("task-$taskId"), "the merge card's task row").visibleBounds.top
        val waitingTop = requireVisible(By.res("group-waiting"), "the waiting group's heading").visibleBounds.top
        assertTrue("Its task waits on you\n${dump()}", waitingTop < rowTop)
        picture("tasks-ready-card")
        tap(By.res("task-$taskId"))
        cardTitle(title)
        requireVisible(By.res("tab-home").checked(true), "Home, where the ready card shows")
        requireAbsent(By.res("task-record-title"), "The row brings its card forward, not its record")
        val page = pageOf(title)
        requireVisible(inCard(page, "card-task-key").text(fixture.getString("key")), "the task's key in the card's bar")
        requireVisible(inCard(page, "card-aside"), "the card's minus")

        // The section's style sets the label in capitals, which the WebView may read out as drawn: match it in any case.
        val seenLabel = By.text(Pattern.compile(Pattern.quote(fixture.getString("sinceSeenLabel")), Pattern.CASE_INSENSITIVE or Pattern.UNICODE_CASE))
        val summary = By.text(fixture.getString("sinceSeenSummary"))
        val story = By.text(fixture.getString("why"))
        reveal(summary, "the crewmate's summary since the version the captain saw", BODY_MS)
        reveal(story, "the story's Why")
        val labelTop = requireVisible(seenLabel, "the label naming the version the captain saw", 1_000).visibleBounds.top
        val summaryTop = requireVisible(summary, "the summary beside the story's Why", 1_000).visibleBounds.top
        val whyTop = requireVisible(story, "the story's Why beside the summary", 1_000).visibleBounds.top
        assertTrue("The label sits over the summary\n${dump()}", labelTop < summaryTop)
        assertTrue("The summary comes before the story's Why\n${dump()}", summaryTop < whyTop)
        picture("merge-card-since-seen")
        control(page, "card-action-merge", "Merge")
        statusLineAbove(page, "card-action-merge")
        picture("merge-card")

        // INF-3149, the person's steps before the crew's; INF-8391, both after the story, near the card's foot.
        // The reason ends the person's box and the crew's box follows it, so with the reason in view both boxes show, if
        // only in part on a small screen; each lead is then read on its own.
        reveal(By.text("Why only you: The crew cannot reach the noticeboard inside the harbour office.").hasAncestor(By.res(page)),
            "why only the person can take the step")
        val required = requireVisible(inCard(page, "card-required-actions"), "the steps only the person can take")
        val crew = requireVisible(inCard(page, "card-after-merge"), "the crew's steps")
        assertTrue("The person's steps come first\n${dump()}", required.visibleBounds.top < crew.visibleBounds.top)
        picture("merge-required-action-reason")
        reveal(By.text(fixture.getString("requiredLead")).hasAncestor(By.res(page)), "the lead of the steps only the person can take")
        reveal(By.text(fixture.getString("crewLead")).hasAncestor(By.res(page)), "the lead of the crew's steps")
        // The risk: seven dots at the card's head that open each dimension's words and the crewmate's why.
        CardNodes.toTop(device)
        control(page, "card-risk", "the card's risk dots").tapWhenStill()
        requireVisible(By.res("risk-blast").hasDescendant(By.textStartsWith(fixture.getString("blast"))), "the blast radius's words in the risk sheet")
        picture("merge-risk")
        tap(By.res("viewer-done"))
        assertTrue("Done left the risk sheet up\n${dump()}", waitForGone(By.res("risk-sheet")))
        reveal(inCard(page, "card-revised"), "the line saying when the card was revised")

        // The thread is on the card's back: the latest line at the face's foot turns the card over, and Card turns it
        // back to the face, which leaves the back undrawn.
        control(page, "thread-cue", "the thread's latest line on the card's face").tapWhenStill()
        requireVisible(By.res("card-back"), "the card's back")
        onTheBack(CREW_ANSWER, "the crewmate's answer on the thread")
        onTheBack(SURVEY_LINE, "the line another task's crewmate wrote on the thread")
        // INF-2225: a line another task's crewmate wrote names its true writer in the Mac's words.
        onTheBack(fixture.getString("threadContributor"), "the writer under the survey crewmate's line")
        picture("merge-thread")
        tap(By.res("thread-return"))
        assertTrue("Card left the card's back drawn\n${dump()}", waitForGone(By.res("card-back")))

        reveal(inCard(page, "card-reply"), "the reply field").text = words
        requireVisible(inCard(page, "card-reply").text(words), "the typed words in the reply")
        putAside(page, title)
        homeUntil("card-state", "Put aside minimizes the card on the computer", method = "GET") {
            it.optJSONObject("mergeCard")?.optBoolean("minimized") == true
        }
        seeText(READING_NOTE_WORDS, BODY_MS)
        home("show-titled", body = title)
        pageTo(title)
        reveal(inCard(page, "card-reply").text(words), "the typed words, kept through Put aside")

        val news = home("merge-news").getString("title")
        val later = control(page, "card-action-later", "Not yet")
        // The captain, on the plan: "a tooltip per button that has what the "a line per button" has" - on a phone, TalkBack's.
        assertEquals("Not yet says what follows its press\n${dump()}", "The chart waits on its branch.",
            later.accessibilityNodeInfo.stateDescription?.toString())
        later.tapWhenStill()
        assertTrue("Not yet left the card on Home\n${dump()}", leftHome(page))
        val past = homeUntil("card-state", "The computer recorded the choice", method = "GET") { !it.isNull("merge") }
            .getJSONObject("merge")
        assertEquals("The words in the reply went with the choice: $past", words,
            written(past.getJSONArray("answers"), fixture.getString("anythingElse")))
        pageTo(news)
        putAside(pageOf(news), news)
    }

    private fun answerPutAsideThenDone() {
        val fixture = home("answer-note-fixture")
        val title = fixture.getString("title")
        val taskId = fixture.getString("taskId")
        val cardId = fixture.getString("id")
        pageTo(title)
        val page = pageOf(title)
        assertEquals("The answer note's one button\n${dump()}", DONE, label(reveal(inCard(page, "note-done"), "the note's Done")))
        reveal(By.text(fixture.getString("answerText")), "the answer's words", BODY_MS)
        putAside(page, title)
        // The card leaves at the tap, before the computer answers, so its task is read once the computer has it aside.
        homeUntil("card-state", "Put aside minimizes the answer on the computer", method = "GET") { minimized(it, cardId) }
        val aside = answerState(taskId)
        assertEquals("Put aside never answers the task: $aside", "active", aside.getString("status"))
        assertTrue("The answer stays open: $aside", aside.getBoolean("cardOpen"))
        assertTrue("Its task still waits on you: $aside", aside.getBoolean("ready"))

        home("show-titled", body = title)
        pageTo(title)
        reveal(inCard(page, "note-done"), "the note's Done, back with its card")
        openRecord(taskId)
        requireVisible(By.res("record-answer-done").enabled(true), "the record's Done")
        closeRecord()
        val hidden = answerState(taskId)
        assertEquals("Hiding the record never answers its task: $hidden", "active", hidden.getString("status"))
        assertTrue("Its task still waits on you: $hidden", hidden.getBoolean("ready"))
        tab("home")
        pageTo(title)
        openRecord(taskId)
        tap(By.res("record-answer-done").enabled(true))
        assertTrue("The record's Done stayed after its press\n${dump()}", waitForGone(By.res("record-answer-done")))
        val completed = answerState(taskId, expected = "done")
        assertEquals("The record's Done answers the task: $completed", "done", completed.getString("status"))
        assertEquals("answered", completed.getString("reason"))
        assertFalse("The answered task waits on no one: $completed", completed.getBoolean("ready"))
        closeRecord()
        tab("home")

        val next = home("answer-note-fixture")
        val nextTitle = next.getString("title")
        val nextTaskId = next.getString("taskId")
        pageTo(nextTitle)
        val nextPage = pageOf(nextTitle)
        assertEquals("The answer note's one button\n${dump()}", DONE, label(reveal(inCard(nextPage, "note-done"), "the note's Done")))
        val dones = device.findObjects(By.clickable(true).hasAncestor(By.res(nextPage))).count { label(it) == DONE }
        assertEquals("The note draws one Done\n${dump()}", 1, dones)
        home("hold-card-action", body = """{"channel":"inf:cards:note-done"}""")
        control(nextPage, "note-done", "the note's Done").tapWhenStill()
        home("card-action-held")
        assertTrue("Done puts the answer away at the tap\n${dump()}", leftHome(nextPage))
        val pending = answerState(nextTaskId)
        assertEquals("The answer shown at the tap is not the computer's receipt: $pending", "active", pending.getString("status"))
        assertTrue("Its task still waits on you until the computer answers: $pending", pending.getBoolean("ready"))
        home("release-card-action")
        val answered = answerState(nextTaskId, expected = "done")
        assertEquals("The note's Done answers the task: $answered", "done", answered.getString("status"))
        assertEquals("answered", answered.getString("reason"))
        assertFalse("The answered task waits on no one: $answered", answered.getBoolean("ready"))
    }

    private fun questionHiddenThenDeclined() {
        val fixture = home("question-record-fixture")
        val taskId = fixture.getString("taskId")
        val cardId = fixture.getString("cardId")
        tab("tasks")
        tap(By.res("task-$taskId"))
        requireVisible(By.res("dismiss-question"), "the record's Decline, opened from the first mate question's row")
        closeRecord()
        val hidden = questionState(taskId, cardId)
        assertEquals("Hiding the record never ends its question: $hidden", "open", hidden.getString("status"))
        assertTrue("An open question has no ending: $hidden", hidden.isNull("reason"))
        assertTrue("The question's card stays on the stack: $hidden", hidden.getBoolean("cardOnStack"))
        assertEquals("Hiding the record runs no move: $hidden", 0, hidden.getJSONArray("runs").length())

        tap(By.res("task-$taskId"))
        requireVisible(By.res("dismiss-question").enabled(true), "the record's Decline")
        home("hold-card-action", body = """{"channel":"inf:task:run"}""")
        tap(By.res("dismiss-question"))
        home("card-action-held")
        assertTrue("Decline shows at the tap, before the computer answers\n${dump()}", waitForGone(By.res("dismiss-question")))
        val pending = questionState(taskId, cardId)
        assertEquals("A Decline shown at the tap is not the computer's recorded ending: $pending", "open", pending.getString("status"))
        picture("question-dismiss-at-tap")
        home("release-card-action")
        val ended = questionState(taskId, cardId, expected = "done")
        assertEquals("Decline ends the question: $ended", "done", ended.getString("status"))
        assertEquals("answered", ended.getString("reason"))
        assertFalse("The declined question's card leaves the stack: $ended", ended.getBoolean("cardOnStack"))
        val runs = ended.getJSONArray("runs")
        assertEquals("One move ended the question: $ended", 1, runs.length())
        assertEquals("dismiss-question", runs.getJSONObject(0).getString("move"))
        assertEquals("captain", runs.getJSONObject(0).getJSONObject("actor").getString("kind"))
        closeRecord()
        tab("home")
    }

    /**
     * INF-1524 on Android, what the iPhone's `card-facts` check reads: the host's status line, which the body's page splits
     * off a merge card, draws its words in the card's foot, above the choice `choice`. Compose's `card-facts` tag never
     * reaches the WebView it holds, so the line is the card's lower WebView with words in it, below the body's.
     */
    private fun statusLineAbove(page: String, choice: String): UiObject2 {
        val below = control(page, choice, "the choice under the status line")
        val line = eventually("Never showed above the choices: the merge card's status line", WAIT_MS) {
            runCatching {
                device.findObjects(By.clazz("android.webkit.WebView").hasAncestor(By.res(page)))
                    .filter { it.findObject(By.text(Pattern.compile(".*\\S.*"))) != null }
                    .takeIf { it.size >= 2 }?.maxByOrNull { it.visibleBounds.top }
            }.getOrNull()
        }
        assertTrue("The status line sits above the choices\n${dump()}", line.visibleBounds.bottom <= below.visibleBounds.top)
        return line
    }

    /** The record from the task's row, through the long press's Open record, as the row's press shows its card. */
    private fun openRecord(taskId: String) {
        tab("tasks")
        requireVisible(By.res("task-$taskId"), "the task's row").holdWhenStill()
        tap(By.text(OPEN_RECORD))
        requireVisible(By.res("task-record-title"), "the task's record")
    }

    /**
     * Hides the record with its back chevron. A card that reached the stage while Home showed another raises the new-card
     * notice, which floats over Tasks in the chevron's band until it is read, opened or swiped away (INF-13587); one over
     * the chevron is swiped away first, since a tap there opens that card on Home.
     */
    private fun closeRecord() {
        val back = requireVisible(By.res("record-back"), "the record's back chevron").visibleBounds
        device.findObject(By.res("phone-notice"))?.visibleBounds?.takeIf { Rect.intersects(it, back) }?.let { notice ->
            device.swipe(notice.centerX(), notice.centerY(), notice.centerX(), notice.centerY() - dp(80), 20)
            assertTrue("The new-card notice stayed after a swipe up\n${dump()}", waitForGone(By.res("phone-notice")))
        }
        tap(By.res("record-back"))
        assertTrue("The record stayed open\n${dump()}", waitForGone(By.res("task-record-title")))
    }

    private fun answerState(taskId: String, expected: String? = null): JSONObject =
        home("answer-note-state", body = JSONObject().put("taskId", taskId).apply { if (expected != null) put("expectedStatus", expected) }.toString())

    private fun questionState(taskId: String, cardId: String, expected: String? = null): JSONObject =
        home("question-record-state", body = JSONObject().put("taskId", taskId).put("cardId", cardId)
            .apply { if (expected != null) put("expectedStatus", expected) }.toString())

    private fun minimized(state: JSONObject, cardId: String): Boolean {
        val cards = state.getJSONArray("cards")
        return (0 until cards.length()).map { cards.getJSONObject(it) }.any { it.optString("id") == cardId && it.optBoolean("minimized") }
    }

    private fun written(answers: JSONArray, name: String): String? {
        for (index in 0 until answers.length()) {
            val answer = answers.getJSONObject(index)
            if (answer.optString("name") == name) return answer.optString("written")
        }
        return null
    }

    private companion object {
        /** The merge card's thread lines (tests/helpers/phoneHome.ts, "merge-card"). */
        const val CREW_ANSWER = "Yes: the chart keeps it clear at every tide."
        const val SURVEY_LINE = "The survey boat checked the evening tide marks; they match the chart."
        /** The join note's body (tests/helpers/phoneHome.ts). */
        const val READING_NOTE_WORDS = "This card belongs to the disposable test home."
        /** English words from strings.xml: `phoneRowMoveOpenRecord` and an answer note's `noteDone` label. */
        const val OPEN_RECORD = "Open record"
        const val DONE = "Done"
    }
}
