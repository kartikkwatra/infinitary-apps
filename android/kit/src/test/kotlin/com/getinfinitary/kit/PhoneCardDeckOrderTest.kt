package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * INF-11143's deck order, ported for Android Swipe to decide: the card that comes up after a throw is the card drawn
 * underneath, and nothing moves the deck while a throw holds it. INF-20538, the captain: "the next card that reveals is
 * often a card that i've already seen repeatedly"; their answer: new cards first, drawn underneath before the swipe; once
 * nothing new is left, the next one in the stack. The iPhone's `PhoneCardDeckOrderTests`.
 */
class PhoneCardDeckOrderTest {
    private fun version(id: String) = PhoneSwipeCardVersion(id, offerId = "offer-$id", face = "offer-$id")

    /** Every set of new cards of `ids`. */
    private fun freshSets(ids: List<String>) = (0 until (1 shl ids.size)).map { bits -> ids.filterIndexed { at, _ -> (bits shr at) and 1 == 1 }.toSet() }

    /**
     * Formal verification, bounded check: after a throw the card that comes up is the card the deck drew underneath while
     * the finger held it, never a card held for Undo or leaving, and it stays shown when the earlier choice's send leaves
     * the stack, when the 4-second hold ends and when the thrown card leaves, whichever cards are new. Every stack of 1 to 7
     * cards, every set of new ones, every shown card, and an earlier throw still held on any other card or none, in the
     * app's order: drag, let go, commit (which sends the earlier choice), its send landing, the hold ending. The card that
     * comes up is read as it shows, as the app reads it. A new card that arrives in front while the finger holds the deck
     * comes up only when nothing was drawn underneath.
     */
    @Test fun theCardThatComesUpIsTheCardDrawnUnderneath() {
        var states = 0
        for (count in 1..7) {
            val ids = (1..count).map { "card-$it" }
            for (new in freshSets(ids)) for (shown in ids) for (earlier in listOf<String?>(null) + ids.filter { it != shown }) {
                states++
                val name = "$ids new $new shown $shown earlier ${earlier ?: "none"}"
                val hold = PhoneSwipeHold<String>()
                if (earlier != null) hold.hold(version(earlier), "Send", earlier)

                val drawn = PhoneCardDeckOrder.underneath(shown, ids, new, hold.hidden).firstOrNull()

                val (token, effect) = hold.hold(version(shown), "Send", shown)
                val cameUp = PhoneCardDeckOrder.comesUp(shown, drawn, ids, ids, new, hold.hidden)
                assertEquals("$name: came up", drawn, cameUp)
                val overArrival = PhoneCardDeckOrder.comesUp(shown, drawn, ids, listOf("arrival") + ids, new + "arrival", hold.hidden)
                assertEquals("$name: came up as a card arrived", drawn ?: "arrival", overArrival)
                if (cameUp != null) {
                    assertFalse("$name: $cameUp is held or leaving", cameUp in hold.hidden)
                    assertTrue("$name: $cameUp is a thrown card", cameUp != earlier && cameUp != shown)
                }
                val left = new - setOfNotNull(cameUp)

                var stack = ids
                if (effect is PhoneSwipeHold.Effect.Send) {
                    assertEquals("$name: sent", earlier, effect.entry.payload)
                    stack = stack - effect.entry.version.cardId
                    hold.stackChanged(stack.map(::version))
                }
                var selected = PhoneCardDeckOrder.keeps(cameUp, previous = ids, ids = stack, fresh = left, hidden = hold.hidden)
                assertEquals("$name: the earlier send moved the deck", cameUp, selected)

                val ended = hold.timerFired(token)
                assertEquals("$name: the hold sent", PhoneSwipeHold.Effect.Send(PhoneSwipeHold.Entry(token, version(shown), "Send", shown)), ended)
                val before = stack
                selected = PhoneCardDeckOrder.keeps(selected, previous = before, ids = stack, fresh = left, hidden = hold.hidden)
                assertEquals("$name: the hold's end moved the deck", cameUp, selected)
                assertTrue("$name: the sent card shows again underneath",
                    PhoneCardDeckOrder.underneath(selected ?: "", stack, left, hold.hidden).none { it == shown })
                stack = stack - shown
                hold.stackChanged(stack.map(::version))
                selected = PhoneCardDeckOrder.keeps(selected, previous = before, ids = stack, fresh = left, hidden = hold.hidden)
                assertEquals("$name: the thrown card leaving moved the deck", cameUp, selected)
                assertTrue("$name: ${hold.hidden} stay hidden after the stack dropped them", hold.hidden.isEmpty())
            }
        }
        // Each count n gives 2^n sets of new cards times n shown cards times n choices of earlier card (n - 1 others or none).
        assertEquals(listOf(2, 16, 72, 256, 800, 2304, 6272).sum(), states)
    }

    /**
     * Formal verification, bounded check: a read card never comes up while a new one waits; new cards come up in stack
     * order; with nothing new left, the next card in the stack comes up, going round; and the second card underneath is the
     * one that comes up after the first. Every stack of 1 to 7 cards, every set of new ones, every shown card and any one
     * card held for Undo or none. The next card is worked out by stepping round the stack one place at a time.
     */
    @Test fun newCardsComeUpBeforeReadOnes() {
        var states = 0
        for (count in 1..7) {
            val ids = (1..count).map { "card-$it" }
            for (new in freshSets(ids)) for (shown in 0 until count) for (held in listOf<Int?>(null) + (0 until count).filter { it != shown }) {
                states++
                val hidden = setOfNotNull(held?.let { ids[it] })
                val name = "$ids new $new shown ${ids[shown]} held $hidden"
                val gone = setOfNotNull(shown, held).toMutableSet()
                var at = shown
                val expected = mutableListOf<String>()
                while (gone.size < count && expected.size < 2) {
                    val first = (0 until count).firstOrNull { it !in gone && ids[it] in new }
                    if (first != null) at = first else do { at = if (at == count - 1) 0 else at + 1 } while (at in gone)
                    gone += at
                    expected += ids[at]
                }
                val under = PhoneCardDeckOrder.underneath(ids[shown], ids, new, hidden)
                assertEquals(name, expected, under)

                // Two throws, each landing on what was drawn at its touch: the second lands on the second card.
                val first = PhoneCardDeckOrder.comesUp(ids[shown], under.firstOrNull(), ids, ids, new, hidden + ids[shown])
                assertEquals("$name: the first throw", expected.firstOrNull(), first)
                if (first == null) continue
                val next = PhoneCardDeckOrder.underneath(first, ids - ids[shown], new - first, hidden).firstOrNull()
                assertEquals("$name: the second throw", expected.getOrNull(1), next)
            }
        }
        assertEquals(listOf(2, 16, 72, 256, 800, 2304, 6272).sum(), states)
    }

    /** The captain's report as it happened: each new card lands before the same old one, which came up after every decision. */
    @Test fun theSameOldCardWaitsWhileNewOnesDo() {
        var stack = listOf("old-1", "new-1", "new-2", "old-2", "new-3")
        var new = setOf("new-2", "new-3")
        var shown = "new-1"
        val seen = (1..4).map {
            val before = stack
            stack = stack - shown
            shown = PhoneCardDeckOrder.keeps(shown, previous = before, ids = stack, fresh = new, hidden = emptySet()) ?: "none"
            new = new - shown
            shown
        }
        // Once nothing is new, the last new card stood at the end, so the next card is the first.
        assertEquals(listOf("new-2", "new-3", "old-1", "old-2"), seen)
    }

    /** A card that arrives under the finger waits one more swipe: the card drawn at the touch comes up, the new one under it. */
    @Test fun aCardArrivingUnderTheFingerWaitsOneMoreSwipe() {
        val ids = listOf("card-1", "card-2", "card-3")
        val drawn = PhoneCardDeckOrder.underneath("card-1", ids, emptySet()).firstOrNull()
        val after = ids + "card-4"
        assertEquals("card-2", PhoneCardDeckOrder.comesUp("card-1", drawn, ids, after, setOf("card-4"), setOf("card-1")))
        assertEquals(listOf("card-4", "card-3"), PhoneCardDeckOrder.underneath("card-2", after, setOf("card-4"), setOf("card-1")))
    }

    @Test fun theLastCardDrawsTheFirstUnderIt() {
        val ids = listOf("card-1", "card-2", "card-3", "card-4")
        assertEquals(listOf("card-1", "card-2"), PhoneCardDeckOrder.underneath("card-4", ids, emptySet()))
        assertEquals(listOf("card-4", "card-1"), PhoneCardDeckOrder.underneath("card-2", ids, emptySet(), setOf("card-3")))
        assertTrue(PhoneCardDeckOrder.underneath("card-9", ids, setOf("card-1")).isEmpty())
    }

    /** A new card comes up, else the next after the closed one in the stack as it stood; Home opening shows the first card. */
    @Test fun aCardClosedElsewhereBringsUpTheNextInStackOrder() {
        val previous = listOf("card-1", "card-2", "card-3", "card-4")
        val none = emptySet<String>()
        assertEquals("card-1", PhoneCardDeckOrder.keeps("card-4", previous = previous, ids = listOf("card-1", "card-2", "card-3"), fresh = none, hidden = none))
        assertEquals("card-3", PhoneCardDeckOrder.keeps("card-4", previous = previous, ids = listOf("card-1", "card-2", "card-3"), fresh = setOf("card-3"), hidden = none))
        assertEquals("card-4", PhoneCardDeckOrder.keeps("card-2", previous = previous, ids = listOf("card-1", "card-3", "card-4"), fresh = none, hidden = setOf("card-3")))
        assertEquals("card-4", PhoneCardDeckOrder.comesUp("card-2", "card-3", previous, listOf("card-1", "card-4"), none, none))
        assertNull(PhoneCardDeckOrder.keeps("card-1", previous = listOf("card-1"), ids = emptyList(), fresh = none, hidden = none))
        assertEquals("card-1", PhoneCardDeckOrder.keeps(null, previous = emptyList(), ids = previous, fresh = setOf("card-3"), hidden = none))
    }

    @Test fun aSettledSendShowsItsCardAgain() {
        val hold = PhoneSwipeHold<String>()
        hold.hold(version("card-1"), "Send", "card-1")
        hold.flush()
        assertEquals(setOf("card-1"), hold.hidden)
        hold.settled("card-1")
        assertTrue(hold.hidden.isEmpty())
        hold.leave("card-2")
        assertEquals(setOf("card-2"), hold.hidden)
    }

    /**
     * Formal verification, bounded check: a throw or tapped fly-off whose flight was cancelled (by Undo, a chevron, the
     * count's menu, the switch or a close) never holds or sends its choice when it lands, and each thrown choice is sent
     * at most once. Every sequence of six events from eight, 8^6 = 262,144, driven through the flights and the hold as
     * the deck drives them.
     */
    @Test fun aStaleFlightNeverHoldsOrSends() {
        val events = listOf("throw", "land-current", "land-stale", "cancel", "timer", "flush", "undo", "card-closed")
        val total = 1 shl 18
        for (code in 0 until total) {
            val flights = PhoneSwipeFlights()
            val hold = PhoneSwipeHold<String>()
            val flying = mutableMapOf<Long, String>()
            val stale = mutableMapOf<Long, String>()
            val cancelled = mutableSetOf<String>()
            val sent = mutableMapOf<String, Int>()
            var thrown = 0
            val path = (0 until 6).map { events[(code shr (3 * it)) and 7] }
            fun record(effect: PhoneSwipeHold.Effect<String>) {
                if (effect !is PhoneSwipeHold.Effect.Send) return
                val choice = effect.entry.payload
                sent[choice] = (sent[choice] ?: 0) + 1
                assertEquals("$path: $choice sent twice", 1, sent[choice])
                assertFalse("$path: $choice was cancelled in flight and still sent", choice in cancelled)
            }
            for (event in path) when (event) {
                // A second throw waits for the flying card: the deck takes no drag while one flies.
                "throw" -> if (!flights.flying) { thrown++; flying[flights.begin()] = "choice-$thrown" }
                "land-current" -> {
                    val token = flights.current
                    val choice = token?.let { flying[it] }
                    if (token != null && choice != null && flights.land(token)) {
                        flying.remove(token)
                        record(hold.hold(version(choice), "Send", choice).second)
                    }
                }
                "land-stale" -> for ((token, choice) in stale) assertFalse("$path: $choice's cancelled flight landed", flights.land(token))
                "cancel" -> {
                    val token = flights.current
                    val choice = token?.let { flying[it] }
                    if (token != null && choice != null) {
                        flights.cancel(); flying.remove(token); stale[token] = choice; cancelled += choice
                    }
                }
                "timer" -> hold.current?.token?.let { record(hold.timerFired(it)) }
                "flush" -> record(hold.flush())
                "undo" -> hold.undo()
                else -> hold.stackChanged(emptyList())
            }
        }
    }
}
