package com.getinfinitary.kit

import com.getinfinitary.kit.PhoneBrowserGate.Answer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A task's browser on the phone (outside request #1382: sign in to a site from the phone alone, then give control back;
 * docs/android/task-browser.md). The captain's answer on its plan: "Ask for Face ID, a fingerprint or the passcode
 * each time"; and for a page a take on another screen holds, "Ask once, when this phone opens a page it did not take".
 * The iPhone's twin is `PhoneBrowserTests`.
 */
class PhoneBrowserTest {
    /** A computer that answers yes to everything and keeps what it was asked, in order. */
    private class Computer(var detail: JsonElement = JsonNull) : PhoneBrowserLink {
        override var showsBrowsers = true
        override val homeName = "Mac mini"
        val asked = mutableListOf<String>()
        var answer: JsonElement = json(mapOf("ok" to true))
        var returned: JsonObject = JsonObject(emptyMap())
        /** The next watch gets no answer, as on a connection that dropped. */
        var watchFails = false
        private fun hear(ask: String): JsonElement { asked += ask; return answer }

        override suspend fun browserDetail(task: String) = detail
        override suspend fun watchBrowser(task: String, everyMs: Int, still: Boolean) {
            hear("watch")
            if (watchFails) { watchFails = false; throw PhoneError.Unavailable }
        }
        override suspend fun unwatchBrowser(task: String) { hear("unwatch") }
        override suspend fun sizeBrowser(task: String, room: PhoneBrowserRoom?) {
            hear(if (room == null) "size own" else "size ${room.width}x${room.height}")
        }
        val inputs = mutableListOf<JsonObject>()
        override suspend fun sendToBrowser(task: String, input: JsonObject): JsonElement { inputs += input; return hear("input") }
        override suspend fun takeBrowser(task: String, handle: PhoneBrowserFact.Handle) = hear("take ${handle.session} ${handle.generation}")
        override suspend fun returnBrowser(task: String, handle: PhoneBrowserFact.Handle, answer: JsonObject): JsonElement {
            returned = answer
            return hear("return ${answer.keys.sorted().joinToString(",")}")
        }
        override suspend fun answerBrowser(task: String, handle: PhoneBrowserFact.Handle, ask: Int, answer: String) = hear("answer $ask $answer")
        override suspend fun stopBrowser(task: String) = hear("stop")
        override suspend fun reopenBrowser(task: String) = hear("reopen")
    }

    private fun detail(control: String?, vararg more: Pair<String, Any?>): JsonElement = json(mapOf("browser" to buildMap<String, Any?> {
        put("state", "open"); put("session", "s1"); put("generation", 1); put("page", 1)
        put("site", "accounts.example.com"); put("url", "https://accounts.example.com/sign-in")
        if (control != null) put("control", control)
        putAll(more)
    }))
    private fun fact(control: String?, vararg more: Pair<String, Any?>): PhoneBrowserFact =
        PhoneBrowserFact.read(detail(control, *more)["browser"])?.confirmed(true) ?: error("The browser's fact reads")

    /** The page on the phone's screen, whose hold the person confirmed here unless [confirmed] is false. */
    private suspend fun CoroutineScope.shown(computer: Computer, confirmed: Boolean = true): PhoneBrowserPage {
        val holds = PhoneBrowserHolds()
        if (confirmed) holds.confirm("t1", PhoneBrowserFact.Handle("s1", 1))
        return PhoneBrowserPage("t1", computer, PhoneBrowserGate { Answer.Yes }, holds, this).also { it.show("screen") }
    }

    /** What a computer answers a request card's open-browser press. */
    private val pressed = json(mapOf("effect" to mapOf("target" to "browser", "browser" to mapOf("taskId" to "t1", "session" to "s1", "generation" to 1))))

    private val PhoneBrowserPage.refusal: String? get() = state.value.refusal

    /**
     * The rule: nothing that takes a page is sent before the person confirms on the phone, and one yes covers one take.
     * Every order of five presses, each Take control or a request card's open-browser button, answered yes, no or with no
     * lock set.
     */
    @Test fun nothingTakesAPageWithoutAFreshConfirmation() = runTest {
        val kinds = listOf(Answer.Yes, Answer.No, Answer.NoLock)
        for (order in 0 until 7776) {
            val picks = listOf(1, 6, 36, 216, 1296).map { order / it % 6 }
            val answers = picks.map { kinds[it % 3] }
            val computer = Computer(detail("waiting"))
            var asks = 0
            val gate = PhoneBrowserGate { answers[asks++] }
            val holds = PhoneBrowserHolds()
            val page = PhoneBrowserPage("t1", computer, gate, holds, this).also { it.show("screen") }
            answers.forEachIndexed { at, answer ->
                val before = computer.asked.count { it.startsWith("take") }
                var refusal: String? = null
                if (picks[at] < 3) { page.takeControl(); refusal = page.refusal } else try {
                    assertEquals("press $at of $picks", "t1", gate.openBrowser(holds) { computer.asked += "take by card"; pressed })
                } catch (refused: PhoneError) { refusal = refused.message }
                assertEquals("each press asks once: $picks", at + 1, asks)
                assertEquals("press $at of $picks", if (answer == Answer.Yes) 1 else 0, computer.asked.count { it.startsWith("take") } - before)
                assertEquals("press $at of $picks", when (answer) {
                    Answer.Yes -> null
                    Answer.No -> "Not confirmed. The browser stays as it was."
                    Answer.NoLock -> "Set a passcode on this phone or tablet before you take control of a task's browser."
                }, refusal)
            }
        }
    }

    /**
     * The rule: the person's touches, keys, addresses and answers reach a page only while they hold it, confirmed that hold
     * on this phone, and look at it.
     */
    @Test fun onlyAHeldPageOnTheScreenTakesInput() = runTest {
        val held = detail("captain", "ask" to mapOf("id" to 4, "kind" to "camera"))
        val states = listOf(
            Triple("held", held, true),
            Triple("held elsewhere", held, false),
            Triple("crewmate", detail(null), false),
            Triple("waiting", detail("waiting"), false),
            Triple("taking", detail("taking"), false),
            Triple("stopped", json(mapOf("browser" to mapOf("state" to "stopped", "stopped" to "captain"))), false),
            Triple("none", json(emptyMap<String, Any>()), false),
        )
        val point = PhoneBrowserPoint(10.0, 10.0)
        for ((name, detail, holds) in states) for (looking in listOf(true, false)) for (way in 0 until 7) {
            val computer = Computer(detail)
            val page = shown(computer, confirmed = name != "held elsewhere")
            if (!looking) page.hide("screen")
            computer.asked.clear()
            when (way) {
                0 -> page.send(PhoneBrowserInput.tap(point))
                1 -> page.send(PhoneBrowserInput.typed("secret"))
                2 -> page.scroll(point, 0.0, 40.0)
                3 -> page.open("example.com")
                4 -> page.move(PhoneBrowserInput.go("back"))
                5 -> page.answerDialog(1, accept = true, text = null)
                else -> page.answer(4, "allow")
            }
            testScheduler.advanceUntilIdle()
            // An answer to a site's question needs the hold alone: its words stand beside the page, not on it.
            assertEquals("$name, looking $looking, way $way: ${computer.asked}", holds && (looking || way == 6),
                computer.asked.any { it == "input" || it.startsWith("answer") })
        }
    }

    /**
     * The captain's choice: a page this phone did not take asks once. Until then it is watched at its own size and asks
     * nothing of the person but to confirm; coming back to it asks nothing more, and another hold asks again.
     */
    @Test fun aPageThisPhoneDidNotTakeAsksOnce() = runTest {
        val ask = "ask" to mapOf("id" to 4, "kind" to "camera")
        for (counted in listOf(true, false)) {
            fun held(hold: Int) = if (counted) detail("captain", ask, "hold" to hold) else detail("captain", ask)
            val computer = Computer(held(1))
            val holds = PhoneBrowserHolds()
            var asks = 0
            var answer = Answer.No
            suspend fun open(): PhoneBrowserPage = PhoneBrowserPage("t1", computer, PhoneBrowserGate { asks += 1; answer }, holds, this).also {
                it.show("screen")
                it.fits(390.0, 620.0)
            }
            fun watchedOnly(why: String, page: PhoneBrowserPage) {
                val fact = page.state.value.fact ?: error("$why: no fact")
                assertTrue("$why, counted $counted", fact.heldElsewhere && !page.held)
                assertNull("$why, counted $counted", PhoneBrowserWords.question(fact))
                assertEquals("$why, counted $counted", "captain", page.state.value.driver)
            }
            val first = open()
            watchedOnly("opened", first)
            assertEquals(0, asks)
            assertEquals(listOf("watch"), computer.asked)
            first.takeControl()
            watchedOnly("a no changes nothing", first)
            assertEquals(1, asks)
            assertEquals(listOf("watch"), computer.asked)
            answer = Answer.Yes
            first.takeControl()
            assertTrue(first.held)
            assertEquals(2, asks)
            assertEquals(listOf("watch", "take s1 1", "size 390x620"), computer.asked)
            assertEquals(4, first.state.value.fact?.let(PhoneBrowserWords::question)?.id)

            // Its screen closed and opened again, as after leaving for a code.
            first.hide("screen")
            val again = open()
            assertTrue(again.held)
            assertEquals(2, asks)

            // Returned and taken again on another screen while this phone showed something else.
            again.hide("screen")
            if (!counted) { computer.detail = detail(null); again.refresh() }
            computer.detail = held(2)
            watchedOnly("another hold", open())

            // A request card's own press is a take of this phone's, read first while the crewmate's action still runs.
            PhoneBrowserGate { Answer.Yes }.openBrowser(holds) { pressed }
            computer.detail = detail("taking")
            val taken = open()
            assertFalse(taken.held)
            computer.detail = held(3)
            taken.refresh()
            assertTrue(taken.held)
        }
    }

    /** The plan: watching keeps the page's own size, control lays it out for the phone, and leaving the app keeps control. */
    @Test fun onlyAHeldPageIsLaidOutForThePhone() = runTest {
        val computer = Computer(detail(null))
        val page = shown(computer)
        page.fits(390.0, 620.0)
        assertEquals(listOf("watch"), computer.asked)
        computer.detail = detail("captain")
        page.takeControl()
        assertEquals(listOf("watch", "take s1 1", "size 390x620"), computer.asked)
        page.hide("screen")
        computer.asked.clear()
        assertTrue(page.held)
        assertNull(page.picture.value)
        page.show("screen")
        assertEquals(listOf("watch", "size 390x620"), computer.asked)
        computer.detail = detail("waiting")
        page.refresh()
        assertEquals("size own", computer.asked.last())
    }

    /** The plan: the page shows here again once the computer answers, so a watch it never heard is asked again. */
    @Test fun aWatchThatGotNoAnswerIsAskedAgain() = runTest {
        val computer = Computer(detail(null))
        computer.watchFails = true
        val page = shown(computer)
        page.refresh()
        val heard = computer.asked.size
        assertTrue("${computer.asked}", heard >= 2)
        page.refresh()
        assertEquals("a watch that was heard is not asked twice", heard, computer.asked.size)
    }

    /** The record's tab and the full screen share one page: the first to leave does not take the picture from the other. */
    @Test fun aPageStaysWatchedWhileAnyViewShowsIt() = runTest {
        val computer = Computer(detail(null))
        val page = shown(computer)
        page.show("tab")
        page.hide("tab")
        assertFalse("unwatch" in computer.asked)
        val picture = PhoneBrowserPicture("t1", byteArrayOf(1), 390.0, 620.0, PhoneBrowserPicture.Focus.None, sharp = false)
        page.heard(picture)
        assertEquals(picture, page.picture.value)
        page.hide("screen")
        assertEquals("unwatch", computer.asked.last())
        page.heard(picture)
        assertNull("a picture on its way as the page was hidden is not kept", page.picture.value)
    }

    /**
     * The return question's answers go with Return control: the site its rule is for, the rule, a hidden page and the words
     * left in the request's field. A page the person's own press opened has no crewmate to answer.
     */
    @Test fun returningControlCarriesTheQuestionsAnswers() = runTest {
        val computer = Computer(detail("captain", "kept" to true, "canHide" to true, "keepAs" to "example.com", "rule" to "ask"))
        val page = shown(computer)
        assertFalse("a listed site starts from its own rule", page.state.value.automatic)
        page.automatic(true); page.hidePage(true)
        assertTrue(page.returnControl("Signed in"))
        assertEquals(json(mapOf("site" to "example.com", "automatic" to true, "hidePage" to true, "words" to "Signed in")), computer.returned)

        computer.detail = detail("captain", "own" to true, "kept" to true)
        page.refresh()
        assertTrue(page.returnControl("Signed in"))
        assertEquals("return ", computer.asked.last())
    }

    /** A tick to hide a page is for that page: another page, or a new hold, starts without it. */
    @Test fun hidingAPageDoesNotOutliveIt() = runTest {
        val computer = Computer(detail("captain", "canHide" to true))
        val page = shown(computer)
        page.hidePage(true)
        computer.detail = detail("captain", "canHide" to true, "url" to "https://accounts.example.com/sign-in#code")
        page.refresh()
        assertTrue("an address's part after # is the same page", page.state.value.hidePage)
        computer.detail = detail("captain", "canHide" to true, "url" to "https://accounts.example.com/keys")
        page.refresh()
        assertFalse(page.state.value.hidePage)
        page.hidePage(true)
        for (control in listOf("waiting", "captain")) {
            computer.detail = detail(control, "canHide" to true, "url" to "https://accounts.example.com/keys")
            page.refresh()
        }
        page.takeControl()
        assertTrue(page.held)
        assertFalse("a new hold starts without it", page.state.value.hidePage)
    }

    /** A computer without the pictures this phone paces is never asked for its browser, and the screen says to update it. */
    @Test fun anOlderComputerGetsTheUpdateWords() = runTest {
        val computer = Computer(detail("captain"))
        computer.showsBrowsers = false
        val page = shown(computer)
        page.send(PhoneBrowserInput.tap(PhoneBrowserPoint(1.0, 1.0)))
        page.takeControl()
        testScheduler.advanceUntilIdle()
        assertEquals(emptyList<String>(), computer.asked)
        assertEquals("Update Infinitary on Mac mini to show this task's browser here.", page.needsUpdate)
    }

    /** The update words stand in the page's place, so a computer that comes back older leaves no page drawn earlier. */
    @Test fun aComputerThatComesBackOlderLeavesNoPage() = runTest {
        val computer = Computer(detail("captain"))
        val page = shown(computer)
        assertTrue(page.state.value.open)
        computer.showsBrowsers = false; computer.asked.clear()
        page.show("screen")
        assertEquals(null, page.state.value.fact)
        assertFalse(page.held)
        assertEquals(emptyList<String>(), computer.asked)
        // Updated again, it shows its page as before.
        computer.showsBrowsers = true
        page.refresh()
        assertTrue(page.held)
    }

    /**
     * The rule: a touch on the drawn page is that same place on the page, at any zoom, move, room or keyboard, and a touch
     * beside it is nowhere. 2,000 seeded cases; the touched place is worked out here from the picture's corner.
     */
    @Test fun aTouchLandsWhereThePageIsDrawn() {
        var state = 1382uL
        fun next(low: Double, high: Double): Double {
            state = state * 6364136223846793005uL + 1442695040888963407uL
            return low + (high - low) * (state shr 33).toDouble() / 2147483648.0
        }
        repeat(2000) { number ->
            val pageWidth = next(320.0, 1600.0); val pageHeight = next(240.0, 1200.0)
            val roomWidth = next(320.0, 1100.0); val roomHeight = next(240.0, 1100.0)
            val glass = PhoneBrowserGlass(pageWidth, pageHeight, roomWidth, roomHeight)
            repeat(next(0.0, 6.0).toInt()) {
                when (next(0.0, 4.0).toInt()) {
                    0 -> glass.zoom(next(0.3, 3.0), next(0.0, roomWidth), next(0.0, roomHeight))
                    1 -> glass.pan(next(-900.0, 900.0), next(-900.0, 900.0))
                    2 -> glass.show(PhoneBrowserField.Box(next(0.0, pageWidth), next(0.0, pageHeight), 200.0, 30.0), next(0.0, roomHeight * 0.7))
                    else -> {
                        glass.resize(pageWidth, pageHeight, roomHeight, roomWidth)
                        glass.resize(pageWidth, pageHeight, roomWidth, roomHeight)
                    }
                }
            }
            val across = next(0.0, 1.0); val down = next(0.0, 1.0)
            val touchX = glass.x + across * glass.width
            val touchY = glass.y + down * glass.height
            val point = glass.point(touchX, touchY) ?: error("case $number: a touch on the page is on the page")
            assertEquals("case $number", across * pageWidth, point.x, 0.01)
            assertEquals("case $number", down * pageHeight, point.y, 0.01)
            assertNull("case $number", glass.point(glass.x - 1, touchY))
            assertNull("case $number", glass.point(touchX, glass.y + glass.height + 1))
            assertTrue("case $number: the page is never dragged out of sight",
                glass.x < roomWidth && glass.x + glass.width > 0 && glass.y < roomHeight && glass.y + glass.height > 0)
        }
    }

    /** The plan: the page keeps its size under the keyboard and its picture moves, so the field being typed in stays in sight. */
    @Test fun theFieldStaysAboveTheKeyboard() {
        val glass = PhoneBrowserGlass(390.0, 700.0, 390.0, 700.0)
        glass.show(PhoneBrowserField.Box(20.0, 600.0, 350.0, 44.0), 320.0)
        // The room above the keyboard is 380 tall, so the field's foot, 644 down the page, rests 12 above it.
        assertEquals(-276.0, glass.y, 0.0)
        assertEquals(700.0, glass.height, 0.0)
        glass.show(null, 0.0)
        assertEquals(0.0, glass.y, 0.0)
    }

    /** Words go whole as the desktop's paste does, so a password's every character reaches the page; Return submits. */
    @Test fun typedWordsGoWholeAndReturnIsAKey() {
        val words = PhoneBrowserInput.typed("pä ss\"1")
        assertEquals(listOf("down", "up"), words.map { it["type"].text })
        assertEquals("paste", words[0]["command"].text)
        assertEquals("pä ss\"1", words[0]["clipboard"].text)
        assertEquals("Enter", PhoneBrowserInput.typed("\n")[0]["key"].text)
        assertEquals(emptyList<JsonObject>(), PhoneBrowserInput.typed(""))
        assertEquals(listOf("move", "down", "up"), PhoneBrowserInput.tap(PhoneBrowserPoint(12.0, 30.0)).map { it["type"].text })
    }

    /**
     * The ask: a password typed for one field never lands in another. Words the keyboard still composes go to the page
     * before the person's next tap, move or address, and before control goes back.
     */
    @Test fun composedWordsGoBeforeWhatThePersonAsksNext() = runTest {
        for (way in 0 until 4) {
            val computer = Computer(detail("captain"))
            val page = shown(computer)
            var composing = "kaze"
            page.onFinishWords = {
                val words = composing
                composing = ""
                if (words.isNotEmpty()) page.send(PhoneBrowserInput.typed(words))
            }
            when (way) {
                0 -> page.send(PhoneBrowserInput.tap(PhoneBrowserPoint(10.0, 10.0)))
                1 -> page.move(PhoneBrowserInput.go("back"))
                2 -> page.open("example.com")
                else -> page.returnControl()
            }
            testScheduler.advanceUntilIdle()
            assertEquals("way $way: ${computer.asked}", "kaze", computer.inputs.first()["clipboard"].text)
            // The words are a key going down and up, and what the person asked comes after both.
            val next = if (way == 3) computer.asked.indexOfFirst { it.startsWith("return") } else computer.inputs.indexOfFirst { "clipboard" !in it && "key" !in it }
            assertEquals("way $way: ${computer.asked}", if (way == 3) 3 else 2, next)
        }
    }

    /** The desktop's words beside the page, for the states a sign-in meets. */
    @Test fun thePageSaysWhatTheDesktopSays() {
        val passkey = PhoneBrowserWords.question(fact("captain", "ask" to mapOf("id" to 2, "kind" to "passkey", "allowed" to false)))
        assertNotNull(passkey)
        assertFalse("a passkey needs Chrome's window on its computer", passkey!!.allows)
        assertTrue(passkey.declines)
        val camera = "ask" to mapOf("id" to 3, "kind" to "camera")
        assertEquals("accounts.example.com asks to use your camera.", PhoneBrowserWords.question(fact("captain", camera))?.words)
        assertEquals(true, PhoneBrowserWords.question(fact("captain", camera))?.allows)
        assertNull(PhoneBrowserWords.question(fact("waiting", camera)))
        assertEquals(
            "accounts.example.com asked for a passkey. Chrome shows a passkey only on the computer it runs on, so it told the site none is available. Look on the page for a password or a code.",
            PhoneBrowserWords.told(fact("captain", "told" to mapOf("site" to "accounts.example.com"))),
        )
        val insecure = fact("captain", "blocked" to "insecure", "url" to "http://shop.example.com/")
        assertEquals("http://shop.example.com/", insecure.httpOffer)
        assertNull(fact(null, "blocked" to "insecure").httpOffer)
        assertTrue(fact("captain", "url" to "http://shop.example.com/").notSecure)
        assertFalse(fact("captain", "url" to "http://localhost:5173/").notSecure)
        assertNull(PhoneBrowserWords.stale(insecure, PhoneBrowserFact.Handle("s1", 1)))
        assertEquals("This card's browser stopped when Infinitary quit; only what you signed in to for a sign-in request stays.",
            PhoneBrowserWords.stale(insecure, PhoneBrowserFact.Handle("s0", 1)))
        assertEquals("This card's browser has stopped, so this is the task's newer one, which kept nothing from it.",
            PhoneBrowserWords.stale(insecure, PhoneBrowserFact.Handle("s1", 0)))
    }

    /** An address https did not answer keeps its words and its Open over http until the page moves on. */
    @Test fun aTypedAddressThatDidNotOpenSaysSoUntilThePageMoves() = runTest {
        val computer = Computer(detail("captain"))
        val page = shown(computer)
        computer.answer = json(mapOf("ok" to false, "text" to "shop.example.com did not answer over https.", "http" to true))
        page.open(" shop.example.com ")
        assertEquals("shop.example.com", page.state.value.overHttp)
        assertEquals("shop.example.com did not answer over https.", page.refusal)
        computer.detail = detail("captain", "url" to "https://shop.example.com/")
        page.refresh()
        assertEquals("shop.example.com", page.state.value.overHttp)
        computer.detail = detail("captain", "url" to "https://accounts.example.com/other")
        page.refresh()
        assertNull(page.state.value.overHttp)
        assertNull(page.refusal)
    }
}
