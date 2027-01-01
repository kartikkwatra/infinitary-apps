package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
 * add", which the approved plan for its tabs carries to every press of Find, Added and Mine. The iPhone kit's
 * `PhoneCommunityTests` holds the same. INF-19771 gives the phones an item's own page and a panel's picture: "The phones ask
 * the first mate's computer for pages and pictures", and "A computer too old to answer says so in place of the page".
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneCommunityTest {
    private val mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Test Mac mini")
    private val none = StandInComputer.json(emptyList<String>())
    private val perKind = mapOf("panel" to 0, "runbook" to 0)
    private val reads = mapOf(
        PhoneRequest.`listingFind`.raw to StandInComputer.json(mapOf(
            "state" to "ready", "readAt" to 1_798_000_000_000, "shared" to perKind, "found" to perKind, "rows" to emptyList<String>(),
        )),
        PhoneRequest.`star`.raw to StandInComputer.json(mapOf("starred" to false)),
        PhoneRequest.`runbooks`.raw to none, PhoneRequest.`addedPanels`.raw to none, PhoneRequest.`listingsMine`.raw to none,
    )
    private val pressed = mapOf(
        PhoneRequest.`listingAdd`.raw to StandInComputer.json(mapOf("state" to "asking", "cardId" to "card-add")),
        PhoneRequest.`addedUpdate`.raw to StandInComputer.json(mapOf("went" to "asking", "card" to "card-update")),
        PhoneRequest.`addedTurnOn`.raw to none, PhoneRequest.`runbookRemove`.raw to none, PhoneRequest.`addedPanelRemove`.raw to none,
        PhoneRequest.`share`.raw to StandInComputer.json(mapOf("started" to true, "taskId" to "task-1", "title" to "Share", "already" to false)),
    )

    private val ofItems = mapOf(
        PhoneRequest.`listingLook`.raw to StandInComputer.json(mapOf("state" to "refused", "why" to "withdrawn")),
        PhoneRequest.`listingPicture`.raw to StandInComputer.json(mapOf("png" to "cGljdHVyZQ==")),
    )

    /** One press a side offers, what it sends the computer, and the card its answer names. */
    private data class Pressed(val side: PhoneCommunity.Side, val kind: String, val item: String, val sends: String, val card: String? = null) {
        val press = PhoneCommunityPage.Press(kind, "item", item, "", "")
    }

    private val presses = listOf(
        Pressed(PhoneCommunity.Side.Find, "add", "runbook", "${PhoneRequest.`listingAdd`.raw} item", "card-add"),
        Pressed(PhoneCommunity.Side.Find, "update", "panel", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "update", "runbook", "${PhoneRequest.`addedUpdate`.raw} item", "card-update"),
        Pressed(PhoneCommunity.Side.Added, "turn-on", "panel", "${PhoneRequest.`addedTurnOn`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "runbook", "${PhoneRequest.`runbookRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Added, "remove", "panel", "${PhoneRequest.`addedPanelRemove`.raw} item"),
        Pressed(PhoneCommunity.Side.Mine, "share", "panel", "${PhoneRequest.`share`.raw} panel item"),
        Pressed(PhoneCommunity.Side.Mine, "take-back", "runbook", "${PhoneRequest.`share`.raw} runbook item take-back"),
    )

    private data class Case(val access: String, val inReach: Boolean, val finds: Boolean, val keeps: Boolean, val opened: Boolean)

    private val both = listOf(true, false)
    private val cases = listOf("full", "read").flatMap { access ->
        both.flatMap { inReach -> both.flatMap { finds -> both.flatMap { keeps -> both.map { Case(access, inReach, finds, keeps, it) } } } }
    }

    @Before fun words() = EnglishWords.use()

    private inner class Harness(val test: TestScope) {
        val computer = StandInComputer(reads + pressed + ofItems)
        private var dialed = false
        val session = PhoneSession(
            mac = mac,
            dialer = { if (dialed) throw PhoneSocketEnded(null) else { dialed = true; computer } },
            scope = test.backgroundScope,
            appVersion = "1.0.0",
            now = { test.testScheduler.currentTime },
            wall = { test.testScheduler.currentTime },
            random = { 1.0 },
            decoding = StandardTestDispatcher(test.testScheduler),
        )
        val community = PhoneCommunity(session.communityHome, script = null)
        private var counted = 0

        fun reach(one: Case) = reach(one.access, listOfNotNull(
            PhoneContract.communityFind.takeIf { one.finds }, PhoneContract.communityTabs.takeIf { one.keeps },
        ))

        fun reach(access: String, answers: List<String>) {
            session.start()
            test.runCurrent()
            computer.welcome(0, "reload", access = access, changes = answers)
            test.runCurrent()
            computer.answer()
            test.runCurrent()
            assertEquals(PhoneReach.InReach, session.reach.value)
        }

        /** Runs `work` while the computer answers whatever it is asked. */
        fun answering(work: suspend () -> Unit) {
            val job = test.backgroundScope.launch { work() }
            repeat(40) { if (job.isActive) { test.runCurrent(); computer.answer(); test.runCurrent() } }
            assertEquals("The work ended once the computer answered", false, job.isActive)
        }

        /** The computer stops answering and the patience passes: the session reads it out of reach. */
        fun lose() {
            computer.cancel(1001)
            test.advanceTimeBy(PhoneSession.PATIENCE_MS * 2 + 1)
            test.runCurrent()
            assertEquals(PhoneReach.Lost, session.reach.value)
        }

        /** The presses and asks of an item that reached the computer since they were last taken, each as its channel and what it named. */
        fun taken(): List<String> {
            val sent = computer.invokes.filter { it["channel"].text.let { channel -> channel in pressed || channel in ofItems } }
            return sent.drop(counted).also { counted = sent.size }.map { frame ->
                val named = (frame["args"] as JsonArray).first()
                val words = named.text?.let(::listOf) ?: listOfNotNull(named["kind"].text, named["id"].text, named["ask"].text)
                "${frame["channel"].text} ${words.joinToString(" ")}"
            }
        }
    }

    /**
     * Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
     * computer that has Find or is too old for it × one that has Added and Mine or is too old for them × each side read
     * before or not × each of the 8 presses the sides offer, 256 cases, on the real session. The rule: a phone sends a
     * press only in reach of a computer that answers its side and lets the phone change things.
     */
    @Test fun aPhoneThatMayOnlyReadOrIsOutOfReachSendsNoPress() {
        assertEquals(256, cases.size * presses.size)
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one)
            if (one.opened) h.answering {
                for (side in PhoneCommunity.Side.entries) h.community.choose(side)
                h.community.choose(PhoneCommunity.Side.Find)
                h.community.read(fresh = true)
            }
            if (!one.inReach) h.lose()
            for (pressed in presses) {
                var card: String? = null
                h.answering { h.community.choose(pressed.side); card = h.community.press(pressed.press, "row") }
                val goes = one.access == "full" && one.inReach && if (pressed.side == PhoneCommunity.Side.Find) one.finds else one.keeps
                val sent = h.taken()
                if (sent != (if (goes) listOf(pressed.sends) else emptyList<String>())) wrong += "$one, $pressed sent $sent"
                if (card != pressed.card.takeIf { goes }) wrong += "$one, $pressed answered $card"
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private data class ItemCase(val access: String, val inReach: Boolean, val items: Boolean, val pictures: Boolean, val read: Boolean)

    /**
     * Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a computer
     * that answers an item's page or is too old to × one that hands over a panel's picture or is too old to × both read before
     * or not, 32 cases, on the real session. The rule: a phone asks for an item's page or a picture only in reach of a computer
     * that answers it, and never again for a picture it holds.
     */
    @Test fun aPageAndAPictureAreAskedOnlyOfAComputerThatAnswersThem() {
        val cases = listOf("full", "read").flatMap { access ->
            both.flatMap { inReach -> both.flatMap { items -> both.flatMap { pictures -> both.map { ItemCase(access, inReach, items, pictures, it) } } } }
        }
        assertEquals(32, cases.size)
        val item = PhoneCommunityPage.Open("item", "panel", "Item")
        val wrong = mutableListOf<String>()
        for (one in cases) runTest {
            val h = Harness(this)
            h.reach(one.access, listOfNotNull(
                PhoneContract.communityFind, PhoneContract.communityItemPages.takeIf { one.items }, PhoneContract.listedPictures.takeIf { one.pictures },
            ))
            if (one.read) h.answering { h.community.open(item); h.community.picture("print", "item"); h.community.back() }
            h.taken()
            if (!one.inReach) h.lose()
            h.answering { h.community.open(item) }
            val page = h.taken()
            if (page != listOf("${PhoneRequest.`listingLook`.raw} item").takeIf { one.inReach && one.items }.orEmpty()) wrong += "$one asked $page for the page"
            var drawn: ByteArray? = null
            h.answering { drawn = h.community.picture("print", "item") }
            val kept = one.read && one.pictures
            val picture = h.taken()
            if (picture != listOf("${PhoneRequest.`listingPicture`.raw} item").takeIf { one.inReach && one.pictures && !kept }.orEmpty()) wrong += "$one asked $picture for the picture"
            if ((drawn != null) != (kept || one.inReach && one.pictures)) wrong += "$one drew ${drawn?.size}"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    /** Answers Mine's rows as they stand and every look with a page, and keeps what the looks named. */
    private class MadeHome(var mine: Map<String, String>) : CommunityHome {
        val looks = mutableListOf<String?>()
        override val canChange = true
        override val name = "Test Mac mini"
        override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Ready
        override val itemsReach = PhoneCommunity.Reach.Ready
        override val picturesReach = PhoneCommunity.Reach.Ready
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            if (channel == PhoneRequest.`listingsMine`) return StandInComputer.json(listOf(mine))
            assertEquals(PhoneRequest.`listingLook`, channel)
            looks += args.first().text
            return StandInComputer.json(mapOf("state" to "panel"))
        }
    }

    /**
     * INF-21991: a panel shared under another name ("computers, listed as infinitary-panel-computers") opens its listing's
     * page from Mine, and that page follows its row as an item shared under its own name does.
     */
    @Test fun aRenamedItemsPageFollowsItsRowInMine() = runTest {
        val listing = "infinitary-panel-computers"
        val row = mapOf("kind" to "panel", "id" to "computers", "name" to "Computers", "listing" to listing, "stands" to "shared", "version" to "1.0.0")
        val home = MadeHome(row)
        val community = PhoneCommunity(home, script = null)
        community.choose(PhoneCommunity.Side.Mine)
        community.open(PhoneCommunityPage.Open(listing, "panel", "Computers"))
        assertEquals(listOf(listing), home.looks)
        community.read(fresh = false)
        assertEquals("Nothing changed, so the page is not asked for again", listOf(listing), home.looks)
        home.mine = row + ("version" to "1.1.0")
        community.read(fresh = false)
        assertEquals("A new version went live", listOf(listing, listing), home.looks)
        home.mine = row + mapOf("version" to "1.1.0", "stands" to "taken-back")
        community.read(fresh = false)
        assertEquals("The listing was taken back", listOf(listing, listing, listing), home.looks)
    }

    private enum class Step { OpenFirst, OpenSecond, Back, AnswerOldest, AnswerNewest }

    /** Holds each look until it is answered with a file that says whose it is. */
    private class HeldLooks : CommunityHome {
        val held = mutableListOf<Triple<Int, String, CompletableDeferred<JsonElement>>>()
        var asked = 0
        override val canChange = true
        override val name = "Test Mac mini"
        override fun reach(side: PhoneCommunity.Side) = PhoneCommunity.Reach.Ready
        override val itemsReach = PhoneCommunity.Reach.Ready
        override val picturesReach = PhoneCommunity.Reach.Ready
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            assertEquals(PhoneRequest.`listingLook`, channel)
            return CompletableDeferred<JsonElement>().also { held += Triple(++asked, args.first().text.orEmpty(), it) }.await()
        }
    }

    /**
     * Formal verification, bounded check: every order of four steps among opening one item, opening another, going back, and
     * the computer answering the oldest or the newest look it holds, 625 orders. The rule: an item's page shows only what was
     * answered for the opening it stands for, whatever order the answers come in.
     */
    @Test fun aLateLookNeverCoversTheItemOpenedSince() = runTest {
        val steps = Step.entries
        val orders = (0 until 625).map { order -> listOf(order / 125, order / 25 % 5, order / 5 % 5, order % 5).map { steps[it] } }
        val wrong = mutableListOf<String>()
        for (order in orders) {
            val home = HeldLooks()
            val community = PhoneCommunity(home, script = null)
            // The look the page now shown stands for, and what it was answered.
            var shown: Pair<Int, String?>? = null
            for (step in order) {
                when (step) {
                    Step.OpenFirst, Step.OpenSecond -> {
                        val id = if (step == Step.OpenFirst) "first" else "second"
                        backgroundScope.launch { community.open(PhoneCommunityPage.Open(id, "runbook", id)) }
                        runCurrent()
                        shown = home.asked to null
                    }
                    Step.Back -> { community.back(); shown = null }
                    Step.AnswerOldest, Step.AnswerNewest -> if (home.held.isNotEmpty()) {
                        val (turn, id, look) = if (step == Step.AnswerNewest) home.held.removeAt(home.held.lastIndex) else home.held.removeAt(0)
                        look.complete(StandInComputer.json(mapOf("state" to "runbook", "files" to listOf(mapOf("name" to "guide.md", "text" to id)))))
                        runCurrent()
                        if (shown?.first == turn) shown = turn to id
                    }
                }
                // A file opens only from the look the page holds.
                community.read("guide.md")
                if (community.file.value?.text != shown?.second) wrong += "$step in $order showed ${community.file.value?.text}"
                if (community.file.value != null) community.back()
            }
        }
        assertEquals(emptyList<String>(), wrong)
    }
}
