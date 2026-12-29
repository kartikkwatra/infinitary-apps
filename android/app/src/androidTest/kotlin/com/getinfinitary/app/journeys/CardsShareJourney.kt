package com.getinfinitary.app.journeys

import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import com.getinfinitary.app.keyboardLooksToCome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.util.regex.Pattern

/**
 * The `cards-share` part (scripts/android-test-plan.ts), what the iPhone's `testCardShare` checks. INF-14427, the captain's
 * ask to share a card as a link from the phones as from the Mac (docs/card-links.md, "Sharing from the app").
 *
 * Data: the test home's first mate decision with a question, two choices, a file path and a door password
 * (`share-card`), shared through the computer to the share service's stand-in, where a person named Ana votes
 * Every week and leaves a note (`share-card-vote`). INF-15953, the captain's answer that a sharer's first week
 * keeps 7 days and lists 14 and 30 days unavailable with when they open: the test home has made no link yet, so its
 * week has not started.
 * Completion: the card menu offers Share; the sheet finds the path among the private details, and the password by the
 * name before it, with its words and a switch to show them; a word typed in Hide words is listed as hidden; Link lasts
 * lists 14 and 30 days, held off, as opening after the first week; Create link opens Android's own share sheet
 * and leaves one link open; the bar counts one vote and one note and the body draws 1 beside Every week; From
 * the link shows the note and its writer's typed name, marked unchecked; Use in my reply puts the marked quote in the
 * card's reply; Remove takes the note away and the bar counts no notes; hiding another word on the shared card and
 * pressing Update link sends the computer's link a second version; End link leaves no link open.
 */
@RunWith(AndroidJUnit4::class)
class CardsShareJourney : CardBodyJourney() {
    /** The ids of the windows on the screen just before the last night mode change. */
    private var beforeNight: Set<Int> = emptySet()

    @Test fun cardShare() {
        launchFresh()
        join()
        cardTitle(CardLayoutJourney.JOIN_NOTE)
        val fixture = home("share-card")
        val title = fixture.getString("title")
        val path = fixture.getString("path")
        val viewer = fixture.getString("viewer")
        val note = fixture.getString("note")
        showCard(title)
        waitForShownBodyRevealed()
        requireVisible(By.res("card-menu"), "the card menu on the card's bar")
        appearances("share-bar", By.res("card-menu"), "the card menu on the card's bar")

        openShare()
        val detail = inSheet("share-sheet", By.res("share-detail-text").text(path), "the file path among the private details")
        assertEquals(path, detail.text)
        val named = fixture.getString("named")
        inSheet("share-sheet", By.res("share-detail-text").text(named), "the words found by the name before them")
        inSheet("share-sheet", By.textStartsWith("Possible password or key"), "what those words may be")
        inSheet("share-sheet", By.desc("Show $named on the page"), "the switch that shows those words")
        appearances("share-sheet", By.res("share-sheet"), "the Share sheet")
        hideWord("group")

        // Link lasts lists the lengths past the first week's 7 days, held off and saying when they open.
        for (days in listOf(14, 30)) {
            // A row cut by the sheet's foot can show without its words, so the sheet scrolls until the words show.
            inSheet("share-sheet", By.textStartsWith("$days days"), "the words of $days days in Link lasts")
            val later = inSheet("share-sheet", By.res("share-day-$days"), "$days days in Link lasts")
            assertFalse("Link lasts lets $days days be picked in the first week", later.isEnabled)
            val words = later.text ?: later.findObject(By.textStartsWith("$days days"))?.text
            assertEquals("$days days, after your first week", words)
        }

        inSheet("share-sheet", By.res("share-create"), "Create link").tapWhenStill()
        // Android's own share sheet comes up over the app with the link; dismissing it leaves the Share sheet as it was.
        val chooser = By.pkg(Pattern.compile("com\\.android\\.intentresolver|android"))
        if (!device.wait(Until.hasObject(chooser), WAIT_MS)) fail("Android's share sheet never came up after Create link\n${dump()}")
        device.pressBack()
        requireVisible(By.res("share-sheet"), "the Share sheet after Android's share sheet closed")
        requireLinks(1, "Create link")
        val created = links()
        assertEquals("the link's version after Create link", 1, created.getJSONArray("versions").getInt(0))
        // The title as shared holds the hidden word's place, so a Create link that dropped Hide words fails here.
        val shared = created.getJSONArray("titles").getString(0)
        assertFalse("Create link shared the hidden word: $shared", shared.contains("group"))
        assertTrue("Create link shared another title: $shared", shared.contains("How often"))
        inSheet("share-sheet", By.res("share-close"), "Close").tapWhenStill()
        waitForGone(By.res("share-sheet"))

        val vote = home("share-card-vote")
        assertEquals("the share service's count of votes", 1, vote.getInt("votes"))
        assertEquals("the share service's count of notes", 1, vote.getInt("notes"))
        requireVisible(By.res("card-link-input").text(COUNT), "the bar's count of one vote and one note")
        if (!CardNodes.waitUntil(WAIT_MS) { countBeside(bodyTexts(), "Every week") }) {
            fail("The body never drew 1 beside Every week: ${bodyTexts()}\n${dump()}")
        }

        tap(By.res("card-link-input"))
        requireVisible(By.res("link-input-sheet"), "From the link")
        requireVisible(By.res("link-input-text").text(note), "the note's words in From the link")
        val writer = requireVisible(By.res("link-input-voter"), "the note's writer").text.replace(ISOLATES, "")
        assertEquals("$viewer (name not checked)", writer)
        appearances("link-input-sheet", By.res("link-input-sheet"), "From the link")

        inSheet("link-input-sheet", By.res("link-input-use"), "Use in my reply").tapWhenStill()
        waitForGone(By.res("link-input-sheet"))
        CardNodes.reveal(device) { CardNodes.bounds(instrumentation, "card-reply") }
        val reply = requireVisible(By.res("card-reply"), "the card's reply field").text
        assertEquals("A viewer of the link, $viewer (name not checked), wrote:\n> $note", reply)

        tap(By.res("card-link-input"))
        inSheet("link-input-sheet", By.res("link-input-remove"), "Remove").tapWhenStill()
        if (!waitForGone(By.res("link-input-note"))) fail("Remove left the note in From the link\n${dump()}")
        // Close sits at the sheet's top, scrolled away by the reach for Remove, so Back closes the sheet instead.
        device.pressBack()
        if (!waitForGone(By.res("link-input-sheet"))) fail("Back left From the link open\n${dump()}")
        requireVisible(By.res("card-link-input").text(COUNT_REMOVED), "the bar's count once the note was removed")

        openShare()
        hideWord("reads")
        val update = inSheet("share-sheet", By.res("share-update").enabled(true), "Update link once a word was hidden")
        update.tapWhenStill()
        if (!CardNodes.waitUntil(WAIT_MS) { links().getJSONArray("versions").let { it.length() == 1 && it.getInt(0) == 2 } }) {
            fail("Update link sent no second version: ${links()}\n${dump()}")
        }
        requireLinks(1, "Update link")
        // The sheet holds End link off while Update link's answer is on its way.
        inSheet("share-sheet", By.res("share-end").enabled(true), "End link once Update link was answered").tapWhenStill()
        requireVisible(By.res("share-create"), "Create link once the link ended")
        requireLinks(0, "End link")
    }

    /** Opens the card menu and its Share row, once the computer said the card can be shared. */
    private fun openShare() {
        tap(By.res("card-menu"))
        tap(By.res("card-share"))
        requireVisible(By.res("share-sheet"), "the Share sheet")
    }

    /** The test home's count of the card's open links, waited for as the computer takes the phone's request. */
    private fun requireLinks(open: Int, after: String) {
        if (!CardNodes.waitUntil(WAIT_MS) { links().getInt("open") == open }) {
            fail("After $after the card has ${links().getInt("open")} open links, not $open")
        }
    }

    /** The card's open links as the test home reads them from the computer: their count, addresses and versions. */
    private fun links() = home("share-card-links", method = "GET")

    /**
     * Types `word` into the Share sheet's Hide words and sends it with Enter, then waits for it among the hidden words and
     * puts the keyboard down.
     */
    private fun hideWord(word: String) {
        // A sheet just opened, or made again with the activity for a new night mode, reads the card from the start: it
        // says Reading, then adds the preview and Hide words below it and rises to its new height. The preview stands at
        // half the screen until the page reports the height it drew, then shrinks and lifts Hide words. A tap on its way
        // lands where the field was, and Enter goes to the sheet itself, which leaves the word in the field; a swipe
        // toward Hide words while the sheet still reaches past the screen's foot starts inside Android's home gesture,
        // which takes it and closes the sheet. After a night mode change the old activity's sheet can stay among the
        // windows, already drawn, for a moment after the new activity is resumed and before the new sheet shows, so only
        // a sheet alone in a window that came after the change answers.
        CardNodes.waitForDrawn(WAIT_MS) { marker -> drawnSheet(marker) }
        val field = inSheet("share-sheet", By.res("share-hide-field"), "Hide words")
        field.tapWhenStill()
        if (!CardNodes.waitUntil(WAIT_MS) { hideField()?.isFocused == true }) {
            fail("The tap on Hide words left it without the focus, where Enter would not reach it\n${dump()}")
        }
        // The field can hold the focus while its keyboard is still on its way: a sheet made again gets its keyboard
        // slowly, and the app hides and shows one still down 0.7 s after the field asked for it (`KeyboardComesUp`).
        // An Enter pressed while that keyboard comes back can be lost, and a keyboard that came only after the word was
        // hidden has stayed up once the focus left the field, so the word goes in as a person types it: once the
        // keyboard is up and no look at it is still to come, which is also when the keyboard journeys close one.
        if (!CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null && keyboardLooksToCome() == 0 }) {
            fail("No keyboard came for Hide words once it held the focus, even after the app's look at it\n${dump()}")
        }
        field.text = word
        device.pressEnter()
        inSheet("share-sheet", By.res("share-hidden-word").hasDescendant(By.text(word)), "$word among the hidden words")
        // The field's own Done keeps the keyboard up, where it would take a tap meant for the sheet's buttons. Back reaches
        // the keyboard only once the keyboard's back handler is in the sheet's window, which can come seconds after the
        // keyboard shows on a sheet made again, and until then the sheet's own Back closes the sheet. Taking the focus off
        // the field puts the keyboard down without Back, as a keyboard-down button's clearing of the focus does.
        val cleared = hideField()?.performAction(AccessibilityNodeInfo.ACTION_CLEAR_FOCUS)
        if (!CardNodes.waitUntil(WAIT_MS) { hideField()?.isFocused != true && CardNodes.keyboard(instrumentation) == null }) {
            fail("The keyboard stayed up once Hide words was asked to give up the focus, which it answered $cleared\n${dump()}")
        }
        requireVisible(By.res("share-sheet"), "the Share sheet once the keyboard closed")
    }

    /**
     * Hide words' node as the sheet's window holds it now, read past the accessibility cache, or null while no window
     * holds it. Its own focused state is read, since the system's input-focus search asks Compose for a focused node it
     * had not yet noted while the field held the focus and the keyboard was up. Compose clears a focused node's focus
     * when this node is asked to (`ACTION_CLEAR_FOCUS`).
     */
    private fun hideField(): AccessibilityNodeInfo? = windows().values.firstNotNullOfOrNull { find(it, "share-hide-field") }

    /** The old window can still have a drawn preview while the new one is waiting for its first. */
    private fun drawnSheet(marker: String): Boolean {
        val (id, root) = windows().entries.singleOrNull { find(it.value, "share-sheet") != null } ?: return false
        return id !in beforeNight && find(root, marker) != null
    }

    /**
     * The root of every window by the window's id, read past the accessibility cache. The system gives each window an id
     * of its own while it is on the screen, and a sheet made again with its activity opens in a new window.
     */
    private fun windows(): Map<Int, AccessibilityNodeInfo> {
        val automation = instrumentation.uiAutomation
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) automation.clearCache()
        return automation.windows.mapNotNull { window -> window.root?.let { window.id to it } }.toMap()
    }

    private fun find(node: AccessibilityNodeInfo?, id: String, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > MOST_DEPTH) return null
        if (node.viewIdResourceName == id) return node
        for (index in 0 until node.childCount) find(node.getChild(index), id, depth + 1)?.let { return it }
        return null
    }

    /** A node of an open sheet, scrolled to as a person scrolls down its content. */
    private fun inSheet(sheet: String, selector: BySelector, why: String): UiObject2 {
        repeat(SHEET_SCROLLS * 2) {
            waitFor(selector, 1_000)?.let { return it }
            waitFor(By.res(sheet), 1_000)?.scroll(Direction.DOWN, 0.6f)
        }
        return requireVisible(selector, why)
    }

    /** The light and dark pictures of what `showing` holds, as the iPhone's `appearances`. */
    private fun appearances(name: String, showing: BySelector, why: String) {
        picture("$name-light")
        beforeNight = windows().keys
        night(true)
        requireVisible(showing, "$why, in dark")
        picture("$name-dark")
        beforeNight = windows().keys
        night(false)
        requireVisible(showing, "$why, back in light")
    }

    /** The body's words with the count 1 drawn after `label`, in the label's own node or the one after it. */
    private fun countBeside(texts: List<String>, label: String): Boolean {
        val at = texts.indexOfFirst { it.contains(label) }
        if (at < 0) return false
        if (Regex("${Regex.escape(label)}\\s*1\\b").containsMatchIn(texts[at])) return true
        return texts.getOrNull(at + 1)?.trim() == "1"
    }

    private companion object {
        /** The English catalog's `cardLinkVoteCount` and `cardLinkNoteCount` for one each, joined as the bar joins them. */
        const val COUNT = "1 vote · 1 note"
        /** The same for one vote and no notes. */
        const val COUNT_REMOVED = "1 vote · 0 notes"
        /** How deep a search of a window goes, as deep as `CardNodes` reads one. */
        const val MOST_DEPTH = 120
        /** The direction isolates a typed name sits in on screen. */
        val ISOLATES = Regex("[⁨⁩]")
    }
}
