package com.getinfinitary.app.journeys

import android.graphics.Rect
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import com.getinfinitary.app.PhoneApp
import com.getinfinitary.app.PhoneHome
import kotlinx.coroutines.MainScope
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-drafts` part (scripts/android-test-plan.ts), what the iPhone's `testCardDrafts` checks: INF-5445 piece 2,
 * the phone reads and writes the same card drafts as every other screen (docs/ios.md, "Unsent picks on the phone"), and
 * the captain: "make sure the words are not literally resending on every keystroke".
 *
 * Data: the home's `draft-card`, a decision with two required questions on the home's real core, whose
 * `draft-elsewhere` changes the card's draft as a window on a Mac would. Completion: a pick on the phone reaches the
 * computer's draft; words typed key by key reach it in at most two changes; a note queued on the phone reaches it;
 * another screen's pick shows in the body, its words in the card's field and its comment on the note, and all three show
 * again after the app starts again; a pick made out of reach reaches the draft once the computer is back; and the
 * captain's choice takes the draft away; then what a withdrawn card keeps (`withdrawnCardKeepsItsDraft`) and
 * what a card that asks the same again starts with (`questionAskedAgainStartsWithItsPick`).
 */
@RunWith(AndroidJUnit4::class)
class CardsDraftsJourney : Journey() {
    @Test fun draftsGoWithTheCard() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val fixture = home("draft-card")
        val title = fixture.getString("title")
        val part = fixture.getString("part")
        requireVisible(By.res("card-title").text(title), "the draft card", REACH_MS)
        val facts = Facts(::dump)

        facts.check("Before a pick the card counts both questions to answer") { draftCount("2 to answer") }
        facts.check("A pick on the phone shows in the body and reaches the computer's draft") {
            press(TUESDAY)
            shownPicked(TUESDAY)
            waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray().put("tuesday"))))
        }
        facts.check("After a pick the card counts one question to answer") { draftCount("1 to answer") }

        // Words typed key by key go once the captain pauses, never one change a key: the shell's text input sends one
        // key event a character, as a keyboard does.
        facts.check("Words typed key by key reach the computer's draft in at most two changes") {
            val typed = "Book the launch for Tuesday"
            val before = home("draft-state", method = "GET").optJSONObject("draft")?.optInt("revision") ?: 0
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
            tap(By.res("card-reply"))
            // Type once the keyboard is up, as a person does. The tap moves the window's focus from the card's page to
            // the field, so Android starts the field's input twice at once (CHECK_FOCUS, then Compose's restartInput),
            // and a keyboard still busy with the first start can hand an early key to the connection the second replaced,
            // which drops it: the field then read "ook the launch for Tuesday".
            assertTrue("No keyboard came for the card's field\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
            device.executeShellCommand("input text ${typed.replace(" ", "%s")}")
            val typedIn = waitForDraft(JSONObject().put("words", typed))
            val changes = typedIn.getJSONArray("changes")
            val worded = (0 until changes.length()).map { changes.getJSONObject(it) }.filter { it.has("words") }
            val after = typedIn.getJSONObject("draft").getInt("revision")
            // Point at steps aside while the field holds the focus, which Back would leave there as it hides the keyboard,
            // so the keyboard-down button puts both away, as the iPhone's dismissKeyboardForProbe presses its own.
            tap(By.res("hide-keyboard"))
            assertTrue("The keyboard stayed up after its keyboard-down button\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) == null })
            assertTrue("${typed.length} keys sent no change\n${dump()}", worded.isNotEmpty())
            assertTrue("${typed.length} keys sent ${worded.size} changes: $worded\n${dump()}", worded.size <= 2)
            assertEquals("Each change the phone sent moved the draft's revision once\n${dump()}", worded.size, after - before)
        }

        var note: JSONObject? = null
        facts.check("A note queued on the phone reaches the computer's draft") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "point-at") }
            tap(By.res("point-at"))
            press(part)
            requireVisible(By.res("note-editor"), "Point at opens the note editor")
            tap(By.res("note-queue"))
            assertTrue("The note editor stays after Queue\n${dump()}", waitForGone(By.res("note-editor")))
            note = waitForDraft(JSONObject().put("notes", JSONArray().put(""))).getJSONObject("draft").getJSONArray("notes").getJSONObject(0)
        }

        val elsewhere = "Thursday suits the pilot better"
        val comment = "Ask the harbour office first"
        val launch = JSONObject().put("name", "boat").put("values", JSONArray().put("launch"))
            .put("labels", JSONArray().put(LAUNCH)).put("changed", true)
        val change = JSONObject().put("answers", JSONArray().put(launch)).put("words", elsewhere)
        note?.let { change.put("notes", JSONArray().put(it.put("comment", comment))) }
        home("draft-elsewhere", body = change.toString())
        facts.check("Another screen's pick shows in the body") { shownPicked(TUESDAY, LAUNCH) }
        facts.check("Another screen's pick counts both questions answered") { draftCount("2 of 2") }
        facts.check("Another screen's words show in the card's field") { replyReads(elsewhere, "The card's field never showed another screen's words") }
        facts.check("Another screen's comment shows on the note") {
            CardNodes.reveal(device) { textBounds(comment) }
            seeText(comment)
        }
        picture("card-drafts-from-elsewhere")

        facts.check("The app starts again on the draft card and reaches the computer") {
            startAgain()
            requireVisible(By.res("card-title").text(title), "the draft card after the app started again", REACH_MS)
            if (!waitForGone(By.res("reach-line"), OUT_OF_REACH_MS)) fail("The app never reached the computer again\n${dump()}")
        }
        facts.check("After the app starts again the picks show in the body") { shownPicked(TUESDAY, LAUNCH) }
        facts.check("After the app starts again the card counts both questions answered") { draftCount("2 of 2") }
        facts.check("After the app starts again the card's field keeps the words") { replyReads(elsewhere, "The card's field came back without its words") }
        facts.check("After the app starts again the note keeps its comment and counts as not sent") {
            CardNodes.reveal(device) { textBounds(comment) }
            seeText(comment)
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "queued-notes-count") }
            assertEquals("1 note not sent", requireVisible(By.res("queued-notes-count"), "the queued notes' count").text)
        }
        picture("card-drafts-after-restart")

        facts.check("A pick made out of reach reaches the computer's draft once it is back") {
            try {
                home("offline")
                requireVisible(By.textStartsWith("Out of reach"), "the phone out of reach once the test home went offline", OUT_OF_REACH_MS)
                press(THURSDAY)
                shownPicked(THURSDAY, LAUNCH)
                val away = home("draft-state", method = "GET").optJSONObject("draft")
                assertEquals("The computer heard a pick made out of its reach\n${dump()}", listOf("tuesday"), picks(away, "day"))
            } finally {
                home("online")
            }
            // The other screen's pick of the launch, which the phone never changed, still stands beside it.
            waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray().put("thursday")).put("boat", JSONArray().put("launch"))))
        }
        facts.check("A pick made out of reach counts both questions answered") { draftCount("2 of 2") }

        facts.check("The captain's choice takes the draft away") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-action-book") }
            tap(By.res("card-action-book").enabled(true), timeout = OUT_OF_REACH_MS)
            assertTrue("The choice left the draft card up\n${dump()}", waitForGone(By.res("card-title").text(title)))
            waitForDraft(JSONObject().put("gone", true))
        }
        withdrawnCardKeepsItsDraft(facts)
        questionAskedAgainStartsWithItsPick(facts)
        facts.requireAll()
    }

    /**
     * An outside report: a person lost the unsent picks on eight cards when their author withdrew them (docs/ios.md, "Unsent
     * picks on the phone"). The same decision, raised anew and withdrawn while it holds a pick and words: both stay, the foot
     * counts the pick and offers Send my answers beside Close; the minus puts the card aside, and brought back it holds
     * both; a press of Send my answers sends one reply and leaves the card, and Close alone then takes the card and its
     * draft away.
     */
    private fun withdrawnCardKeepsItsDraft(facts: Facts) {
        val title = home("draft-card").getString("title")
        val typed = "After the morning tide"
        requireVisible(By.res("card-title").text(title), "the draft card raised anew", REACH_MS)
        press(TUESDAY)
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
        tap(By.res("card-reply"))
        assertTrue("No keyboard came for the card's field\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
        device.executeShellCommand("input text ${typed.replace(" ", "%s")}")
        waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray().put("tuesday"))).put("words", typed))
        tap(By.res("hide-keyboard"))
        assertTrue("The keyboard stayed up after its keyboard-down button\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) == null })
        picture("card-drafts-before-withdrawal")

        home("draft-withdraw")
        facts.check("A withdrawn card counts its pick, keeps its words and offers Send my answers beside Close") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-send-answers") }
            requireVisible(By.res("card-send-answers"), "Send my answers on the withdrawn card")
            assertEquals("1 pick not sent. Close deletes it.", requireVisible(By.res("card-unsent-picks"), "the withdrawn card's count").text)
            requireVisible(By.res("note-done"), "Close beside Send my answers")
            replyReads(typed, "The withdrawn card's field lost its words")
        }
        picture("card-drafts-withdrawn")
        facts.check("The minus puts the withdrawn card aside, and brought back it holds its pick and words") {
            assertEquals("Put aside", requireVisible(By.res("card-aside"), "the withdrawn card's minus").contentDescription)
            tap(By.res("card-aside"))
            assertTrue("The minus left the withdrawn card up\n${dump()}", waitForGone(By.res("card-title").text(title)))
            val place = home("draft-place", method = "GET")
            assertTrue("The minus closed the withdrawn card: $place", place.getBoolean("ended"))
            assertTrue("The withdrawn card is not put aside: $place", place.getBoolean("aside"))
            home("draft-forward")
            requireVisible(By.res("card-title").text(title), "the withdrawn card brought back", REACH_MS)
            // The body is built again and draws after the title, pushing the foot down: a control found before then leaves the view.
            waitForShownBodyRevealed()
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-send-answers") }
            assertEquals("1 pick not sent. Close deletes it.", requireVisible(By.res("card-unsent-picks"), "the count of the card brought back").text)
            replyReads(typed, "The withdrawn card's field lost its words once put aside")
        }
        facts.check("Send my answers sends one reply with the pick and the words, and the card stays with Close alone") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-send-answers") }
            tap(By.res("card-send-answers").enabled(true))
            assertTrue("Send my answers stayed after its press\n${dump()}", waitForGone(By.res("card-send-answers")))
            requireAbsent(By.res("card-unsent-picks"), "The count stayed after the answers went")
            val replies = home("draft-replies", method = "GET").getJSONArray("replies")
            assertEquals("Send my answers sent more or less than one reply: $replies", 1, replies.length())
            assertEquals(typed, replies.getJSONObject(0).getString("text"))
            assertEquals(listOf("tuesday"), picks(replies.getJSONObject(0), "day"))
        }
        if (exists(By.res("thread-return"))) {
            tap(By.res("thread-return"))
            // The back's foot shows a Close of its own until the front turns in. A reveal that found that one would not scroll
            // the front, whose own Close starts below the card's view on a small screen.
            assertTrue("Card left the withdrawn card's back drawn\n${dump()}", waitForGone(By.res("card-back")))
            waitForShownBodyRevealed()
        }
        picture("card-drafts-withdrawn-sent")
        facts.check("Close takes the withdrawn card and its draft away") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "note-done") }
            tap(By.res("note-done").enabled(true))
            assertTrue("Close left the withdrawn card up\n${dump()}", waitForGone(By.res("card-title").text(title)))
            waitForDraft(JSONObject().put("gone", true))
        }
    }

    /**
     * The captain's answer to the plan, "Filled with your earlier picks, marked as brought over" (docs/ios.md, "Unsent picks
     * on the phone"): a decision withdrawn with a pick on each question, then asked again with one more boat to pick. The new
     * card shows the day picked, says one pick was brought over and leaves the boat to answer; one press of Clear takes the
     * pick and the line away, here and in the computer's draft.
     */
    private fun questionAskedAgainStartsWithItsPick(facts: Facts) {
        val first = home("draft-card", body = JSONObject().put("asks", "first").toString()).getString("title")
        requireVisible(By.res("card-title").text(first), "the card that asks first", REACH_MS)
        waitForShownBodyRevealed()
        press(TUESDAY)
        press(PILOT)
        waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray().put("tuesday")).put("boat", JSONArray().put("pilot"))))
        home("draft-withdraw")

        val again = home("draft-card", body = JSONObject().put("asks", "again").toString()).getString("title")
        requireVisible(By.res("card-title").text(again), "the card that asks again", REACH_MS)
        waitForShownBodyRevealed()
        facts.check("A question asked again starts with its earlier pick, marked as brought over, and one asked differently with none") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-brought-over") }
            assertEquals("1 pick brought over from the card that ended.", requireVisible(By.res("card-brought-over"), "the brought over line").text)
            shownPicked(TUESDAY)
            draftCount("1 to answer")
            waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray().put("tuesday"))))
        }
        picture("card-drafts-brought-over")
        facts.check("Clear takes the pick brought over and its line away") {
            CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-brought-over-clear") }
            tap(By.res("card-brought-over-clear").enabled(true))
            assertTrue("The brought over line stayed after Clear\n${dump()}", waitForGone(By.res("card-brought-over")))
            requireAbsent(By.res("card-brought-over-clear"), "Clear stayed after its press")
            shownPicked()
            draftCount("2 to answer")
            waitForDraft(JSONObject().put("answers", JSONObject().put("day", JSONArray())))
        }
        picture("card-drafts-brought-over-cleared")
    }

    /**
     * Starts the app again as a person's relaunch does, keeping the test alive: the instrumentation runs inside the app's
     * process, which it cannot end, so the process's own first step (`PhoneApp.onCreate`) builds a new `PhoneHome` and a
     * new activity opens on it. A card's draft lives only in the session that home holds, so whatever the card shows after
     * comes from the computer.
     */
    private fun startAgain() {
        device.pressHome()
        waitForStop()
        instrumentation.runOnMainSync {
            val app = instrumentation.targetContext.applicationContext as PhoneApp
            val fresh = PhoneHome(app, MainScope(), app.packageManager.getPackageInfo(app.packageName, 0).versionName)
            PhoneApp::class.java.getDeclaredField("home").apply { isAccessible = true }.set(app, fresh)
        }
        launch()
    }

    /** Each named choice, and no other, shows as picked in the body, read where the card shows it. */
    private fun shownPicked(vararg labels: String) {
        val radios = { CardNodes.read(instrumentation).filter { it.className == "RadioButton" } }
        var seen = emptyList<String>()
        val holds = {
            CardNodes.reveal(device) { radios().map { it.bounds }.reduceOrNull { all, one -> Rect(all).apply { union(one) } } }
            val shot = CardNodes.screen(instrumentation)
            seen = radios().filter { CardNodes.picked(it, shot) }.map { it.label }
            seen.sorted() == labels.sorted()
        }
        if (!CardNodes.waitUntil(WAIT_MS, holds)) fail("The body shows $seen picked, not ${labels.toList()}\n${dump()}")
    }

    /** Presses the body's words, a choice's label or a paragraph, once the card shows them. */
    private fun press(words: String) {
        val bounds = CardNodes.reveal(device) { textBounds(words) } ?: run { fail("The card never shows \"$words\"\n${tree()}"); error("unreachable") }
        device.tapWhenStill(bounds.centerX(), bounds.centerY())
    }

    private fun textBounds(words: String): Rect? =
        CardNodes.topmost(instrumentation).firstOrNull { it.label == words && !it.bounds.isEmpty }?.bounds

    /** The count beside the card's choices, as the iPhone's `card-answers` reads it, within the iPhone's 15 seconds. */
    private fun draftCount(words: String) {
        // The foot scrolls with the card on Android, and UiAutomator finds no Compose node scrolled out of view.
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-answers") }
        // A Compose control keeps its words in a child node.
        val count = { device.findObject(By.res("card-answers"))?.let { node -> node.text?.takeIf { it.isNotEmpty() } ?: node.findObject(By.textStartsWith(""))?.text } }
        if (!CardNodes.waitUntil(15_000) { count()?.startsWith(words) == true })
            fail("The count never read $words: ${runCatching(count).getOrNull() ?: "missing"}\n${dump()}")
    }

    private fun replyReads(words: String, why: String) {
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
        val read = { device.findObject(By.res("card-reply"))?.text }
        if (!CardNodes.waitUntil(WAIT_MS) { read() == words }) fail("$why: ${runCatching(read).getOrNull() ?: "nothing"}\n${dump()}")
    }

    /**
     * Waits until the computer's draft of the card holds these values for each named question, these words and notes, or
     * is gone with `gone`; the home answers once its core's own events show it, with the draft and each change the phone
     * sent.
     */
    private fun waitForDraft(want: JSONObject): JSONObject =
        try { home("draft-wait", body = want.toString()) } catch (failure: AssertionError) { fail("${failure.message}\n${dump()}"); error("unreachable") }

    private fun picks(draft: JSONObject?, name: String): List<String>? {
        val answers = draft?.optJSONArray("answers") ?: return null
        val answer = (0 until answers.length()).map { answers.getJSONObject(it) }.firstOrNull { it.optString("name") == name } ?: return null
        val values = answer.optJSONArray("values") ?: return null
        return List(values.length()) { values.getString(it) }
    }

    private fun tree(): String = CardNodes.tree(instrumentation)

    private companion object {
        const val TUESDAY = "Tuesday"
        const val THURSDAY = "Thursday"
        const val PILOT = "The pilot boat"
        const val LAUNCH = "The survey launch"
    }
}
