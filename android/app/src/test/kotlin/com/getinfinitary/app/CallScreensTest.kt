package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.getinfinitary.kit.PhoneCall
import com.getinfinitary.kit.PhoneCallAudio
import com.getinfinitary.kit.PhoneCallOutput
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneVoiceMoveRefusal
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The call as the approved plan draws it, "in the message box" with its Mute control (docs/live-voice.md, "From a
 * phone"), and its pictures. Whatever the theme, writing direction, text size or width, the person can always stop the
 * call and shut the microphone, so End and Mute are whole on the screen in the message box and on every other tab. The
 * home's side is a stand-in's fixed answers and the phone's sound is silent; `CallJourney` drives the real ones.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CallScreensTest : PhoneScreenFixture() {
    @After fun ownSoundAgain() { phoneCallSound = ::PhoneCallSound }

    @Test fun call() = drawCall("light")
    @Test @Config(qualifiers = "+night") fun callInDark() = drawCall("dark", dark = true)
    @Test @Config(qualifiers = "+ar") fun callInArabic() = drawCall("arabic")
    @Test @Config(fontScale = 2.0f) fun callAtTwiceTheTextSize() = drawCall("text-200")
    @Test @Config(qualifiers = WIDE) fun callOnAWideTablet() = drawCall("wide", wide = true)

    /** The phones start "the same call with the home computer's first mate", so a computer that holds none offers none. */
    @Test fun aComputerFromBeforeCallsOffersNone() {
        val session = inReach(StandInComputer())
        assertTrue(session.canChange)
        compose.onNodeWithTag("call-start").assertDoesNotExist()
    }

    /** A call is a change to the computer, so a phone it only lets read offers none. */
    @Test fun aComputerThatOnlyLetsThePhoneReadOffersNoCall() {
        val computer = StandInComputer(OFFERS)
        val session = inReach(computer, changes = listOf(PhoneContract.callsOffered), access = "read")
        until { computer.answer(); session.homeOffersCalls.value }
        compose.onNodeWithTag("call-start").assertDoesNotExist()
    }

    /** The captain's "let's gate this to alpha builds for now": a computer on a stable release says no, and shows none. */
    @Test fun aComputerOnAStableReleaseOffersNoCall() {
        val computer = StandInComputer(mapOf(PhoneRequest.`callShown`.raw to StandInComputer.json(mapOf("shown" to false))))
        val session = inReach(computer, changes = listOf(PhoneContract.callsOffered))
        until { computer.answer(); computer.invokes.any { it["channel"].text == PhoneRequest.`callShown`.raw } }
        computer.answer(); compose.waitForIdle()
        assertTrue(session.canChange)
        compose.onNodeWithTag("call-start").assertDoesNotExist()
    }

    /**
     * The voice's window moves run on the phone's own stack (docs/live-voice.md, "From a phone"): next shows the stack's
     * next card, Chart the northern entrance to The buoy count is in, and the phone answers with it in front; a turn to
     * the thread of a card with none is refused in the words the voice hears.
     */
    @Test fun runsTheVoicesMovesOnItsOwnStack() {
        val (computer, session) = liveCall()
        until { session.call.shown.value.stage == PhoneCall.Stage.Live && chartShows() }
        says(computer, "kind" to "move", "moveId" to "move-1", "move" to "cards.next")
        until { computer.answer(); moved(computer, "move-1") != null }
        assertEquals(mapOf("ran" to true, "cardId" to "c-buoys"), moved(computer, "move-1"))
        says(computer, "kind" to "move", "moveId" to "move-2", "move" to "cards.thread")
        until { computer.answer(); moved(computer, "move-2") != null }
        assertEquals(mapOf("ran" to false, "refusal" to PhoneVoiceMoveRefusal.noThread), moved(computer, "move-2"))
    }

    /** The button the voice got ready waits lit for the captain's yes, and goes out when the home puts it out. */
    @Test fun lightsTheButtonTheVoiceGotReady() {
        val (computer, session) = liveCall()
        until { session.call.shown.value.stage == PhoneCall.Stage.Live && chartShows() }
        says(computer, "kind" to "armed", "cardId" to "c-chart", "actionId" to "publish")
        until { computer.answer(); session.call.shown.value.armed != null }
        compose.onNodeWithTag("card-action-publish").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, PhoneMessages.`uiCallArmed`()))
        compose.onNodeWithTag("card-action-hold").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
        whole("card-action-publish")
        picture("call-armed-light")
        says(computer, "kind" to "armed", "cardId" to null)
        until { computer.answer(); session.call.shown.value.armed == null }
        compose.onNodeWithTag("card-action-publish").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
    }

    private fun liveCall(): Pair<StandInComputer, PhoneSession> {
        phoneCallSound = { _, _ -> Silence }
        val computer = StandInComputer(OFFERS + mapOf(
            PhoneRequest.`liveVoice`.raw to StandInComputer.json(mapOf("state" to "ready")),
            PhoneRequest.`callStart`.raw to StandInComputer.json(mapOf("started" to true, "callId" to CALL)),
            PhoneRequest.`callMoved`.raw to StandInComputer.json(true),
        ))
        val session = inReach(computer, changes = listOf(PhoneContract.callsOffered, PhoneContract.callVoiceMoves, PhoneContract.callVoiceHeldPresses))
        until { computer.answer(); session.homeOffersCalls.value }
        compose.onNodeWithTag("call-start").performClick()
        until { computer.answer(); computer.invokes.any { it["channel"].text == PhoneRequest.`callStart`.raw } }
        until {
            computer.answer()
            says(computer, "kind" to "state", "state" to "live")
            session.call.shown.value.stage == PhoneCall.Stage.Live
        }
        return computer to session
    }

    /** Home shows Chart the northern entrance, the stack's first card, whose Publish no other card has. */
    private fun chartShows() = compose.onAllNodesWithTag("card-action-publish").fetchSemanticsNodes().isNotEmpty()

    /** What the phone answered the home for a move, as plain values. */
    private fun moved(computer: StandInComputer, moveId: String): Map<String, Any?>? =
        computer.invokes.lastOrNull { it["channel"].text == PhoneRequest.`callMoved`.raw && it["args"].list[1].text == moveId }
            ?.let { invoke -> (invoke["args"].list[2] as JsonObject).mapValues { (_, value) -> (value as? JsonPrimitive)?.let { it.booleanOrNull ?: it.contentOrNull } } }

    private fun drawCall(look: String, dark: Boolean = false, wide: Boolean = false) {
        phoneCallSound = { _, _ -> Silence }
        val computer = StandInComputer(OFFERS + mapOf(
            PhoneRequest.`liveVoice`.raw to StandInComputer.json(mapOf("state" to "ready")),
            PhoneRequest.`callStart`.raw to StandInComputer.json(mapOf("started" to true, "callId" to CALL)),
        ))
        val session = inReach(computer, dark = dark, changes = listOf(PhoneContract.callsOffered))
        until { computer.answer(); session.homeOffersCalls.value }
        whole("call-start")
        picture("call-start-$look")

        compose.onNodeWithTag("call-start").performClick()
        until { computer.answer(); computer.invokes.any { it["channel"].text == PhoneRequest.`callStart`.raw } }
        until {
            computer.answer()
            says(computer, "kind" to "state", "state" to "live")
            session.call.shown.value.stage == PhoneCall.Stage.Live
        }
        says(computer, "kind" to "words", "who" to "captain", "text" to "Which card needs me first?")
        says(computer, "kind" to "words", "who" to "first-mate", "text" to "The harbour card does.")
        until { computer.answer(); session.call.shown.value.caption?.mate == "The harbour card does." }
        compose.onNodeWithTag("call-caption-mate", useUnmergedTree = true).assertTextEquals("The harbour card does.")
        whole("call-end"); whole("call-mute")
        picture("call-$look")

        compose.onNodeWithTag("call-mute").performClick()
        compose.onNodeWithTag("call-mute").assertIsOn()
        compose.onNodeWithTag("call-words", useUnmergedTree = true).assertTextEquals(PhoneMessages.`phoneCallMuted`())
        picture("call-muted-$look")

        if (!wide) {
            compose.onNodeWithTag("tab-tasks").performClick()
            compose.onNodeWithTag("call-chip").assertIsDisplayed()
            whole("call-end"); whole("call-mute")
            picture("call-elsewhere-$look")
            compose.onNodeWithTag("tab-home").performClick()
        }

        says(computer, "kind" to "state", "state" to "ended", "ended" to "provider-closed")
        until { computer.answer(); !session.call.on }
        compose.onNodeWithTag("call-problem").assertTextEquals(PhoneMessages.`phoneCallDropped`())
        whole("call-problem-action"); whole("call-problem-dismiss"); whole("call-start")
        picture("call-dropped-$look")

        // The captain's ask of the dropped call's line: "this banner should have a dismiss button, right?"
        val starts = { computer.invokes.count { it["channel"].text == PhoneRequest.`callStart`.raw } }
        val started = starts()
        compose.onNodeWithTag("call-problem-dismiss").performClick()
        computer.answer()
        compose.onNodeWithTag("call-problem").assertDoesNotExist()
        whole("call-start")
        assertEquals("Dismiss calls nobody", started, starts())
    }

    /** On the screen with no part of it cut off. */
    private fun whole(tag: String) {
        val node = compose.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode()
        val seen = node.boundsInRoot
        assertEquals("$tag is cut off at $seen", node.size.width to node.size.height, seen.width.toInt() to seen.height.toInt())
    }

    private fun says(computer: StandInComputer, vararg fields: Pair<String, Any?>) =
        computer.frame("t" to "live", "channel" to PhoneContract.callLive, "payload" to mapOf("callId" to CALL, *fields))

    private object Silence : PhoneCallAudio {
        override suspend fun allowed() = true
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {}
        override fun play(pcm: ByteArray) {}
        override fun cut() {}
        override fun stop() {}
        override val speaking = false
        override val level = 0.0
    }

    private companion object {
        const val CALL = "call-1"
        /** A computer on an alpha build, which offers calls. */
        val OFFERS = mapOf(PhoneRequest.`callShown`.raw to StandInComputer.json(mapOf("shown" to true)))
    }
}
