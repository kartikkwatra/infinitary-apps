package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * The home screen widget's record, which slot it draws from, and where its taps lead (docs/android.md, "The home screen
 * widget"): the iPhone's `PhoneGlanceTests`, case for case, on Android. The board is the one the desktop records for the
 * project filter (`PhoneProjectFocus.generated.json`), so the widget's counts are read against the counts that fixture's
 * own test owns.
 */
class PhoneGlanceTest {
    @Before fun words() = EnglishWords.use()

    private val mac = PhoneGlance.Computer("9f2c41d0", "Studio")
    private val home: JsonElement by lazy { iosFixture("PhoneProjectFocus.generated.json") }
    private val board by lazy { PhoneBoard.read(home["board"]!!) }
    private val cards by lazy { PhoneCard.list(home["cards"]!!) }
    private val pills by lazy { home["pills"] }

    private fun glance(computer: PhoneGlance.Computer?, at: Double, waiting: Int = 1) = PhoneGlance.make(
        computer, at, waiting, 0, 1,
        listOf(PhoneGlance.Card("card-1", "t-1", "INF-1", "Answer the harbour master", PhoneGlance.Ask.Note, "Infinitary")),
        emptyList(), null,
    )

    /** The fixture's board with each named task's fields replaced. */
    private fun board(changes: Map<String, Map<String, Any?>>): PhoneBoard {
        val tasks = home["board"]["tasks"].list.map { task ->
            val change = changes[task["id"].text] ?: return@map task
            JsonObject((task as JsonObject) + change.mapValues { (_, value) -> json(value) })
        }
        return PhoneBoard.read(JsonObject((home["board"] as JsonObject) + ("tasks" to JsonArray(tasks))))
    }

    /** The fixture's cards with one field of each named card replaced. */
    private fun cards(changes: Map<String, Pair<String, Any?>>): List<PhoneCard> = home["cards"].list.map { card ->
        val (field, value) = changes[card["id"].text] ?: return@map PhoneCard.read(card)
        PhoneCard.read(JsonObject((card as JsonObject) + (field to json(value))))
    }

    // The plan's record: the counts match the app's (the Filter's totals), the cards are Home's stack in order, and the
    // working tasks are the ones those counts call working.
    @Test fun theRecordHoldsWhatHomeShows() {
        val record = PhoneGlance.of(mac, board, cards, at = 1_793_984_400_000.0, colors = null)
        assertEquals(mac, record.computer)
        assertEquals(1_793_984_400_000.0, record.at, 0.0)
        assertEquals(pills["waiting"].whole, record.waiting)
        assertEquals(pills["working"].whole, record.working)
        // Four tasks wait, but Home holds seven cards open: "+N more" counts the cards, not the tasks.
        assertEquals(7, record.open)
        assertEquals(listOf(
            PhoneGlance.Card("card-1", "t-1", "INF-1", "Answer the harbour master", PhoneGlance.Ask.Note, "Infinitary"),
            PhoneGlance.Card("card-5", "t-5", "HAR-5", "Relight the lamp", PhoneGlance.Ask.Note, "Harbour"),
            PhoneGlance.Card("card-fm", null, null, "First mate's note", PhoneGlance.Ask.Note, null),
            PhoneGlance.Card("card-6", "t-6", "HAR-6", "Ring the bell", PhoneGlance.Ask.Note, "Harbour"),
        ), record.cards)
        // Every task here was last written at the same moment, so the board's order holds.
        assertEquals(listOf(
            PhoneGlance.Task("t-2", "INF-2", "Port the row's word"),
            PhoneGlance.Task("t-4", "INF-4", "Sink the piles"),
            PhoneGlance.Task("t-7", "WEB-7", "Compress the hero images"),
        ), record.tasks)
    }

    // INF-7417's live proof: Home keeps a card that was answered or that its author ended until it is put aside, but the
    // widget names only cards that still wait, and counts only those under "+N more".
    @Test fun anAnsweredOrEndedCardIsLeftOut() {
        val stack = cards(mapOf(
            "card-1" to ("ending" to mapOf("how" to "chose", "label" to "Apply", "actionId" to "apply")),
            "card-5" to ("ended" to mapOf("line" to "Its crewmate ended this card: done.", "at" to 1_793_984_400_000)),
        ))
        val record = PhoneGlance.of(mac, board, stack, at = 1.0, colors = null)
        assertEquals(listOf("card-fm", "card-6", "card-7", "card-8"), record.cards.map { it.id })
        assertEquals(5, record.open)
    }

    // docs/ios.md, "The Home Screen widget": the cards are Home's open stack, so a minimized card and one still waiting on
    // its author's first close-out are left out of the rows and of "+N more", as Home leaves them out; a card sent back
    // returns.
    @Test fun aMinimizedOrAuthorAwaitedCardIsLeftOut() {
        val stack = cards(mapOf(
            "card-1" to ("minimized" to true),
            "card-5" to ("awaiting" to "author"),
        ))
        val record = PhoneGlance.of(mac, board, stack, at = 1.0, colors = null)
        assertEquals(listOf("card-fm", "card-6", "card-7", "card-8"), record.cards.map { it.id })
        assertEquals(5, record.open)
        val sentBack = stack.map { card ->
            if (card.id == "card-5") PhoneCard.read(JsonObject(card.value + ("sentBackAt" to JsonPrimitive(1_793_984_400_000)))) else card
        }
        assertEquals(listOf("card-5", "card-fm", "card-6", "card-7"), PhoneGlance.of(mac, board, sentBack, at = 1.0, colors = null).cards.map { it.id })
    }

    // The plan's working tasks are the most recently written first; the board's order breaks only a tie.
    @Test fun theNewestWorkingTasksComeFirst() {
        val changed = board(mapOf("t-7" to mapOf("updatedAt" to 1_793_984_400_000), "t-4" to mapOf("updatedAt" to 1_793_984_390_000)))
        assertEquals(listOf("t-7", "t-4", "t-2"), PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null).tasks.map { it.id })
    }

    // INF-9261, the captain's "Split by color: ember counts crew working now, cyan the rest": a crewmate waiting for its
    // checks (t-13) or with nothing continuing (t-3) is idle, so it never takes a working row or counts as working,
    // however recently it was written.
    @Test fun anIdleCrewmateTakesNoWorkingRow() {
        val changed = board(mapOf("t-13" to mapOf("updatedAt" to 1_793_984_400_000), "t-3" to mapOf("updatedAt" to 1_793_984_390_000)))
        val record = PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null)
        assertEquals(listOf("t-2", "t-4", "t-7"), record.tasks.map { it.id })
        assertEquals(6, record.working)
    }

    // Issue #1174: the widget's working total is the header's, with a task waiting for a time on the board (t-2, which
    // was working and listed).
    @Test fun aTaskWaitingForATimeCountsAsTheHeaderDoes() {
        val changed = board(mapOf("t-2" to mapOf("updatedAt" to 1_793_984_400_000, "workPosture" to mapOf("state" to "active", "reason" to "timed-wait"))))
        val record = PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null)
        assertEquals(5, record.working)
        assertEquals(PhoneProjectFocus.pills(changed).working, record.working)
        assertEquals(false, record.tasks.any { it.id == "t-2" })
    }

    // INF-7418's review: a task resting at Working's end, waiting on others or put off by you, is not working in the
    // counts, so it never takes a working row, however recently it was written.
    @Test fun aRestingTaskTakesNoWorkingRow() {
        val changed = board(mapOf("t-11" to mapOf("updatedAt" to 1_793_984_400_000), "t-12" to mapOf("updatedAt" to 1_793_984_390_000)))
        val record = PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null)
        assertEquals(listOf("t-2", "t-4", "t-7"), record.tasks.map { it.id })
        assertEquals(pills["working"].whole, record.working)
    }

    // The fixture waits on four tasks and works six now, so one task closed tells the waiting total from the working one.
    @Test fun theCountsAreWaitingThenWorking() {
        val changed = board(mapOf("t-7" to mapOf("status" to "done", "closedAt" to 1_793_984_400_000)))
        val record = PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null)
        assertEquals(4, record.waiting)
        assertEquals(5, record.working)
    }

    // INF-8452: the captain's answer "Show it under Working, marked first mate, Start off". A task handed to the first
    // mate is working though no crewmate holds it, so the widget and the Filter's pills count it as the Mac's glance does.
    @Test fun aTaskHandedToTheFirstMateCountsAsWorking() {
        val changed = board(mapOf("t-9" to mapOf(
            "status" to "open", "closedReason" to null, "closedAt" to null, "startedAt" to null, "startPolicy" to "on-request",
            "assignee" to "firstmate", "firstmate" to "handed", "updatedAt" to 1_793_984_400_000,
        )))
        val record = PhoneGlance.of(mac, changed, cards, at = 1.0, colors = null)
        assertEquals(7, record.working)
        assertEquals(PhoneGlance.Task("t-9", "WS-9", "Tidy the workspace notes"), record.tasks.first())
        val pills = PhoneProjectFocus.pills(changed)
        assertEquals(7, pills.working)
        assertEquals(1, pills.projects.first { it.id == "p-ws" }.working)
    }

    // The widget words what a card asks: a merge, a decision among buttons, or a note to read.
    @Test fun aCardSaysWhatItAsks() {
        fun card(text: String) = PhoneCard.read(PhoneJson.parse(text))
        val merge = card("""{"id":"c-m","title":"Merge the pier","author":"crewmate","body":"<p>Ready.</p>","actions":[{"id":"merge","label":"Merge","effect":{"kind":"merge","after":"close"}}]}""")
        val decision = card("""{"id":"c-d","title":"Pick a lamp","author":"crewmate","body":"<p>Which one?</p>","actions":[{"id":"red","label":"Red"},{"id":"green","label":"Green"}]}""")
        val note = card("""{"id":"c-n","title":"Read it","author":"firstmate","body":"<p>Read it.</p>","actions":[]}""")
        assertEquals(PhoneGlance.Ask.Merge, PhoneGlance.ask(merge))
        assertEquals(PhoneGlance.Ask.Decision, PhoneGlance.ask(decision))
        assertEquals(PhoneGlance.Ask.Note, PhoneGlance.ask(note))
    }

    // The plan's limits: up to four cards and three working tasks.
    @Test fun theRecordKeepsFourCardsAndThreeTasks() {
        val many = (1..6).map { PhoneGlance.Card("c-$it", null, null, "Card $it", PhoneGlance.Ask.Note, null) }
        val tasks = (1..5).map { PhoneGlance.Task("t-$it", "INF-$it", "Task $it") }
        val record = PhoneGlance.make(mac, 1.0, 6, 5, 6, many, tasks, null)
        assertEquals(listOf("c-1", "c-2", "c-3", "c-4"), record.cards.map { it.id })
        assertEquals(listOf("t-1", "t-2", "t-3"), record.tasks.map { it.id })
        assertEquals(6, record.waiting)
        assertEquals(5, record.working)
    }

    // The record's bytes: JSON of version 1, which a reader of another version draws as none.
    @Test fun theRecordIsReadOnlyAtItsOwnVersion() {
        val record = glance(mac, at = 1_793_984_400_000.0)
        val bytes = PhoneGlance.encode(record)
        val fields = PhoneJson.parse(bytes.decodeToString()) as JsonObject
        assertEquals(setOf("v", "computer", "at", "waiting", "working", "open", "cards", "tasks"), fields.keys)
        assertEquals(1, fields["v"].whole)
        assertEquals(record, PhoneGlance.decode(bytes))
        val later = """{"v":2,"at":1,"waiting":0,"working":0,"open":0,"cards":[],"tasks":[]}"""
        assertNull(PhoneGlance.decode(later.encodeToByteArray()))
        assertNull(PhoneGlance.decode("not a record".encodeToByteArray()))
    }

    // The plan's two slots: the app's names the computer shown; a push record counts only for that computer and only when
    // newer, and it never changes the theme.
    @Test fun theWidgetDrawsTheNewerSlotForTheComputerShown() {
        val palette = PhoneGlance.Palette("#05070dff", "#0f1424ff", "#96b4ff33", "#e9eef8ff", "#98a4bdff", "#7a86a0ff", "#7fdcffff", "#ffa257ff", "#7fdcffff", "#2e6a8cff")
        val shade = PhoneGlance.Colors(palette, palette)
        val app = glance(mac, at = 100.0).copy(colors = shade)
        val newer = glance(mac, at = 200.0, waiting = 3)
        val older = glance(mac, at = 50.0, waiting = 3)
        val elsewhere = glance(PhoneGlance.Computer("41aa07e3", "Laptop"), at = 300.0, waiting = 3)

        assertNull(PhoneGlance.shown(null, newer))
        assertEquals(app, PhoneGlance.shown(app, null))
        val drawn = PhoneGlance.shown(app, newer)!!
        assertEquals(3, drawn.waiting)
        assertEquals(200.0, drawn.at, 0.0)
        assertEquals(shade, drawn.colors)
        assertEquals(app, PhoneGlance.shown(app, older))
        assertEquals(app, PhoneGlance.shown(app, elsewhere))
        // Once the phone left its computer, a push kept for it draws nothing.
        val left = PhoneGlance.none(at = 400.0, colors = null)
        assertNull(PhoneGlance.shown(left, glance(mac, at = 500.0))!!.computer)
    }

    private class Locked : RuntimeException()

    // INF-7419: a push writes the push slot only for the computer the app shows, since the widget follows it, and only
    // with facts newer than the slot holds of that computer, since FCM may deliver an older message after a newer one;
    // times are compared only within one computer's clock, and a slot that cannot be read now is left unwritten.
    @Test fun thePushSlotKeepsOnlyNewerFactsOfTheComputerShown() {
        val other = PhoneGlance.Computer("4b7e02a9", "Office")
        var shown: PhoneGlance? = glance(mac, at = 100.0)
        var slot: PhoneGlance? = glance(mac, at = 200.0)
        fun keep(pushed: PhoneGlance) = PhoneGlanceSlots.keepPushed(pushed, { shown }, { slot }, { slot = it })
        assertFalse(keep(glance(mac, at = 150.0, waiting = 9)))
        assertFalse(keep(glance(mac, at = 200.0, waiting = 9)))
        assertEquals(glance(mac, at = 200.0), slot)
        // Another computer's push, however new, leaves the shown computer's facts in place.
        assertFalse(keep(glance(other, at = 900.0)))
        assertEquals(glance(mac, at = 200.0), slot)
        assertTrue(keep(glance(mac, at = 260.0, waiting = 2)))
        assertEquals(glance(mac, at = 260.0, waiting = 2), slot)
        // Once the app shows the other computer, its pushes replace a record of the first, whatever that one's clock read.
        shown = glance(other, at = 50.0)
        assertTrue(keep(glance(other, at = 70.0)))
        assertEquals(glance(other, at = 70.0), slot)
        // No computer shown, or none named by the push: nothing is written.
        shown = PhoneGlance.none(at = 80.0, colors = null)
        assertFalse(keep(glance(other, at = 990.0)))
        shown = glance(mac, at = 1.0)
        assertFalse(keep(glance(null, at = 990.0)))
        slot = null
        assertTrue(keep(glance(mac, at = 1.0)))
        assertEquals(glance(mac, at = 1.0), slot)
        expectLocked { PhoneGlanceSlots.keepPushed(glance(mac, at = 900.0), { shown }, { throw Locked() }, { slot = it }) }
        expectLocked { PhoneGlanceSlots.keepPushed(glance(mac, at = 900.0), { throw Locked() }, { slot }, { slot = it }) }
        assertEquals(glance(mac, at = 1.0), slot)
    }

    private fun expectLocked(block: () -> Unit) {
        try { block(); fail("A slot that cannot be read now stops the write") } catch (_: Locked) {}
    }

    // INF-7419 and the plan's "clears the record when a computer is left or forgotten and at first launch": showing no
    // computer empties the push slot as well, so a let-go computer's titles leave the record, even when the push slot
    // cannot be emptied now.
    @Test fun showingNoComputerEmptiesThePushSlot() {
        var app: PhoneGlance? = glance(mac, at = 100.0)
        var pushed: PhoneGlance? = glance(mac, at = 200.0)
        val none = PhoneGlance.none(at = 300.0, colors = null)
        PhoneGlanceSlots.showNone(none, { app = it }, { pushed = null })
        assertEquals(none, app)
        assertNull(pushed)
        app = glance(mac, at = 100.0)
        PhoneGlanceSlots.showNone(none, { app = it }, { throw Locked() })
        assertEquals(none, app)
    }

    // INF-7419 and the plan's "clears the record when a computer is left or forgotten": forgetting a computer the app does
    // not show shows no computer while the app record still names it, as before the next computer's board is read, and
    // otherwise empties the push slot only when it names that computer.
    @Test fun forgettingAComputerNotShownLetsGoOfItsRecords() {
        val other = PhoneGlance.Computer("4b7e02a9", "Office")
        var app: PhoneGlance? = glance(mac, at = 100.0)
        var pushed: PhoneGlance? = glance(other, at = 200.0)
        var shownNone = 0
        fun forget(pin: String) = PhoneGlanceSlots.forgot(pin, { app }, { pushed }, { shownNone += 1; app = null; pushed = null }, { pushed = null })
        // The app shows one computer and the push slot names the other: forgetting the other empties only the push slot.
        forget(other.pin)
        assertEquals(glance(mac, at = 100.0), app)
        assertNull(pushed)
        assertEquals(0, shownNone)
        // A push slot naming the computer shown stays when a third computer is forgotten.
        pushed = glance(mac, at = 200.0)
        forget("e1c9a7f3")
        assertEquals(glance(mac, at = 200.0), pushed)
        assertEquals(0, shownNone)
        // The app record still names the forgotten computer: no computer shows.
        forget(mac.pin)
        assertEquals(1, shownNone)
        assertNull(app)
        assertNull(pushed)
    }

    // The plan's links carry ids only and open the card, the task, Home ready to type, or Home.
    @Test fun theLinksCarryIdsOnly() {
        assertEquals("infinitary://open/card/card-1?computer=9f2c41d0", PhoneGlanceLink.Card("card-1", "9f2c41d0").url)
        assertEquals("infinitary://open/task/t-2?computer=9f2c41d0", PhoneGlanceLink.Task("t-2", "9f2c41d0").url)
        assertEquals("infinitary://open/message", PhoneGlanceLink.Message.url)
        assertEquals("infinitary://open/home", PhoneGlanceLink.Home.url)
        // A pin is base64url, so its `-` and `_` ride as they are; an id with a slash, a question mark or a space is escaped.
        val pin = "c2VwYXJhdGUtc3R1ZGlvLXBpbg_-"
        for (link in listOf(PhoneGlanceLink.Card("a/b?c d+e", pin), PhoneGlanceLink.Task("t-2", pin), PhoneGlanceLink.Message, PhoneGlanceLink.Home)) {
            assertEquals(link.url, link, PhoneGlanceLink.parse(link.url))
        }
    }

    @Test fun otherLinksAreNotTheWidgets() {
        for (text in listOf(
            "infinitary://join?pin=9f2c41d0", "infinitary://open/card/card-1", "infinitary://open/card?computer=9f2c41d0",
            "infinitary://open/card/a/b?computer=9f2c41d0", "infinitary://open/settings", "https://open/home",
            "infinitary://elsewhere/home", "not a link",
        )) {
            assertNull(text, PhoneGlanceLink.parse(text))
        }
    }
}
