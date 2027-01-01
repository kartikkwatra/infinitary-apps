package com.getinfinitary.kit

import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The approved plan for interrupting the first mate, on the phone: the home says which turn may be interrupted, a press
 * names that turn, and the message it was on "waits, marked Interrupted, with Try again beside it" (docs/composer.md,
 * "Interrupting your first mate"). The iPhone's `PhoneFirstmateTurnTests` holds the same.
 */
class PhoneFirstmateTurnTest {
    @Before fun words() = EnglishWords.use()

    private enum class Word { Working, Resting, TurnA, TurnB, NoTurn, Answer }

    /**
     * Rule: whatever order the home's pushes and the answer to the phone's read arrive in, the phone shows the newest word
     * the home sent about its first mate. Every order of up to 6 words, the one answer at any place or none.
     */
    @Test fun theNewestWordStandsInEveryOrder() {
        var cases = 0
        fun check(words: List<Word>) {
            val told = words.fold(PhoneFirstmateWords()) { told, word ->
                when (word) {
                    Word.Working -> told.heard(busy = true)
                    Word.Resting -> told.heard(busy = false)
                    Word.TurnA -> told.heard(PhoneFirstmateTurn("turn-a", offered = true))
                    Word.TurnB -> told.heard(PhoneFirstmateTurn("turn-b", offered = true))
                    Word.NoTurn -> told.heard(turn = null)
                    Word.Answer -> told.answered(busy = true, turn = PhoneFirstmateTurn("turn-read", offered = true))
                }
            }
            val answered = Word.Answer in words
            val busy = when (words.lastOrNull { it == Word.Working || it == Word.Resting }) {
                Word.Working -> true
                Word.Resting -> false
                else -> if (answered) true else null
            }
            val id = when (words.lastOrNull { it == Word.TurnA || it == Word.TurnB || it == Word.NoTurn }) {
                Word.TurnA -> "turn-a"
                Word.TurnB -> "turn-b"
                Word.NoTurn -> null
                else -> if (answered) "turn-read" else null
            }
            assertEquals("$words", busy to id, told.busy to told.turn?.id)
            cases += 1
        }
        fun grow(words: List<Word>) {
            check(words)
            if (words.size < 6) for (word in Word.entries) if (word != Word.Answer || word !in words) grow(words + word)
        }
        grow(emptyList())
        // Each length n: 5^n orders of pushes alone, and n * 5^(n-1) with the answer at one of n places.
        assertEquals(19_531 + 22_461, cases)
    }

    private fun TestScope.reached(computer: StandInComputer, access: String = "full"): PhoneSession {
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { computer },
            scope = backgroundScope,
            appVersion = "1.0.0",
            now = { testScheduler.currentTime },
            wall = { testScheduler.currentTime },
            random = { 1.0 },
            decoding = StandardTestDispatcher(testScheduler),
        )
        session.start(); runCurrent()
        computer.welcome(seq = 0, catchUp = "reload", access = access); runCurrent()
        computer.answer(); runCurrent()
        return session
    }

    private fun StandInComputer.turn(seq: Int, turn: Map<String, Any>?) =
        frame("t" to "push", "seq" to seq, "channel" to "inf:firstmate:turn", "payload" to mapOf("turn" to turn))

    private fun StandInComputer.presses() = invokes.filter { it["channel"].text?.startsWith("inf:firstmate:") == true }
        .map { press ->
            val named = (press["args"] as? JsonArray)?.firstOrNull()
            "${press["channel"].text} ${named["turnId"].text ?: named["askId"].text}"
        }

    /** The plan: a press "names the turn shown", and the button rests until the turn ends. */
    @Test fun aPressNamesTheTurnShownOnce() = runTest {
        val computer = StandInComputer()
        val session = reached(computer)
        backgroundScope.launch { session.interruptFirstmate() }; runCurrent()
        assertEquals("nothing runs, so nothing is interrupted", emptyList<String>(), computer.presses())

        computer.turn(1, mapOf("id" to "turn-7", "offered" to true, "quietMinutes" to 3)); runCurrent()
        assertEquals(PhoneFirstmateTurn("turn-7", offered = true, quietMinutes = 3), session.firstmateTurn.value)
        backgroundScope.launch { session.interruptFirstmate() }; runCurrent()
        assertEquals(listOf("inf:firstmate:interrupt turn-7"), computer.presses())

        computer.turn(2, mapOf("id" to "turn-7", "offered" to true, "stopping" to true)); runCurrent()
        assertTrue(session.firstmateTurn.value?.stopping == true)
        backgroundScope.launch { session.interruptFirstmate() }; runCurrent()
        assertEquals("a turn already stopping is not interrupted again", 1, computer.presses().size)

        computer.turn(3, null); runCurrent()
        assertNull(session.firstmateTurn.value)
    }

    /** The plan: no control where the phone may change nothing. */
    @Test fun aPhoneThatMayChangeNothingInterruptsNothing() = runTest {
        val computer = StandInComputer()
        val session = reached(computer, access = "read")
        computer.turn(1, mapOf("id" to "turn-7", "offered" to true)); runCurrent()
        assertEquals("turn-7", session.firstmateTurn.value?.id)
        backgroundScope.launch { session.interruptFirstmate(); session.tryAgain("ask-hung") }; runCurrent()
        assertEquals(emptyList<String>(), computer.presses())
    }

    /** Try again names its message, and the line above the box is read again, since no push carries its going. */
    @Test fun tryAgainNamesItsMessageAndReadsTheLastTurnAgain() = runTest {
        val computer = StandInComputer()
        val session = reached(computer)
        fun reads() = computer.invokes.count { it["channel"].text == PhoneRequest.`lastTurn`.raw }
        val before = reads()
        backgroundScope.launch { session.tryAgain("ask-hung") }; runCurrent()
        assertEquals(listOf("inf:firstmate:try-again ask-hung"), computer.presses())
        assertEquals("the home has not answered yet", before, reads())
        computer.answer(only = PhoneRequest.`tryAgain`.raw); runCurrent()
        assertEquals(before + 1, reads())
    }

    /** The core's own reading of a message whose turn was interrupted (`scripts/generate-phone-conversation.ts`). */
    @Test fun anInterruptedMessageWaitsForTryAgain() {
        val reading = iosFixture("PhoneConversation.generated.json")["interrupted"]
        val turn = PhoneLastTurn.read(reading["lastTurn"]!!)
        val page = PhoneConversationPage.read(reading["strip"]!!).rounds
        val round = PhoneConversation.strip(turn, page, turn).first()
        assertEquals("ask-hung", round.waitsAsk)
        assertEquals("Interrupted", round.reply?.shown)
        // The Conversation reads its pages without the last turn, so a page names the message itself.
        assertEquals("ask-hung", page.first().waitsAsk)
        // "none on a taken-back message"
        val back = PhoneConversation.strip(turn.copy(takenBack = true), page, turn).first()
        assertTrue(back.takenBack)
        assertNull(back.waitsAsk)
    }
}
