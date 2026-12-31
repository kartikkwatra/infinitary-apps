package com.getinfinitary.app

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.onNodeWithTag
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSocket
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.text
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper

/**
 * INF-14068: once the computer is in reach, a card's browser line shows its site and who drives it, whatever order the
 * computer answers the phone's first reads in. The strip draws from the first cards read, as Home draws it, while a read
 * of its task's record is refused until the computer is in reach, so a board that answered before the last read that
 * reach waits on left the line blank until the task next changed.
 *
 * A bounded check: every order of the first reads' answers runs on the real session and strip, then the two ways a
 * reconnect leaves the strip without its record. The session decodes on the main looper, so each answer is drawn before
 * the next one is sent.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [35])
class CardBrowserLineTest : PhoneScreenFixture() {
    private var session by mutableStateOf<PhoneSession?>(null)
    private var drawn by mutableStateOf(true)

    /** The merge card's strip alone, drawn once the session holds its card. */
    private fun content() = compose.setContent {
        PhoneLook(dark = false) {
            session?.let { session ->
                key(session) {
                    val cards by session.cards.collectAsState()
                    cards.firstOrNull { drawn && it.id == MergeCardFixture.CARD_ID }?.let { CardBrowserStrip(session, it, it.value["attachment"]!!) }
                }
            }
        }
    }

    private fun joined(dial: () -> PhoneSocket): PhoneSession {
        session?.stop()
        val next = PhoneSession(mac, { dial() }, scope, "1.0.0", decoding = Dispatchers.Main)
        session = next
        next.start()
        settle()
        return next
    }

    private fun settle(ms: Long = 1) {
        repeat(2) { ShadowLooper.idleMainLooper(ms, TimeUnit.MILLISECONDS); compose.waitForIdle() }
    }

    private fun line() = compose.onNodeWithTag("card-browser-line").fetchSemanticsNode().config[SemanticsProperties.Text].joinToString("") { it.text }

    /** In reach with every first read answered, in the order the phone asked. */
    private fun StandInComputer.reached(session: PhoneSession, catchUp: String) {
        welcome(0, catchUp)
        settle()
        answer(MergeCardFixture.cards)
        settle()
        assertEquals(PhoneReach.InReach, session.reach.value)
    }

    @Test fun theLineShowsInEveryOrderTheFirstReadsAnswer() {
        content()
        val first = MergeCardFixture.computer()
        joined { first }
        first.welcome(0, "reload")
        settle()
        val channels = first.invokes.map { it["channel"].text!! }
        assertTrue("$channels", channels.containsAll(listOf(PhoneContract.cards, PhoneRequest.`board`.raw)) && channels.toSet().size == channels.size)
        var orders = 0
        val blank = mutableListOf<List<String>>()
        for (order in orders(channels)) {
            val computer = MergeCardFixture.computer()
            val session = joined { computer }
            computer.welcome(0, "reload")
            settle()
            for (channel in order) { computer.answer(MergeCardFixture.cards, only = channel); settle() }
            assertEquals("$order", PhoneReach.InReach, session.reach.value)
            computer.answer(MergeCardFixture.cards)
            settle()
            orders += 1
            if (line() != LINE) blank += order
        }
        println("$orders orders of ${channels.size} first reads, ${blank.size} blank")
        assertEquals("The line is blank after ${blank.size} of $orders orders, the first ${blank.firstOrNull()}", 0, blank.size)
    }

    /** The phone's words stay In reach through a quick reconnect, and a replay that brings no change leaves the board as it was. */
    @Test fun theLineShowsAfterAQuickReconnect() {
        content()
        for (drawnWhileAway in listOf(false, true)) {
            drawn = !drawnWhileAway
            val first = MergeCardFixture.computer()
            val second = MergeCardFixture.computer()
            val dials = ArrayDeque(listOf(first, second))
            val session = joined { dials.removeFirst() }
            first.reached(session, "reload")
            // Drawn before the drop, the strip's read is still out when the connection goes.
            assertEquals(if (drawnWhileAway) 0 else 1, first.invokes.count { it["channel"].text == PhoneRequest.`detail`.raw })
            first.cancel(1001)
            settle()
            drawn = true
            settle(BACKOFF_MS)
            assertEquals("", line())
            second.reached(session, "replay")
            assertEquals(1, session.taskBoard.value?.tasks?.size)
            assertEquals(if (drawnWhileAway) "drawn while away" else "read cut off by the drop", LINE, line())
        }
    }

    private fun orders(of: List<String>): Sequence<List<String>> =
        if (of.size < 2) sequenceOf(of) else of.asSequence().flatMap { first -> orders(of - first).map { listOf(first) + it } }

    private companion object {
        /** The fixture's record: the browser its crewmate opened, held by nobody between its turns. */
        const val LINE = "charts.example.org\u2003nobody is driving"
        /** Past the longest wait before the phone's second dial. */
        const val BACKOFF_MS = 5_000L
    }
}
