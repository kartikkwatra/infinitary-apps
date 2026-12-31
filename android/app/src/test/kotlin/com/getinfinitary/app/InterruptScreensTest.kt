package com.getinfinitary.app

import android.app.Application
import android.view.KeyEvent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.text.TextRange
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The approved plan for interrupting the first mate, on the phone's screens (docs/android.md, "The message box and the
 * Conversation"): the button "in the message box, just before Call or Submit", the quiet line under the box, and the
 * interrupted message that "waits, marked Interrupted, with Try again beside it". The rounds are the core's recorded ones.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class InterruptScreensTest : PhoneScreenFixture() {
    private var pushed = 0

    private fun StandInComputer.push(channel: String, payload: Any?) =
        frame("t" to "push", "seq" to ++pushed, "channel" to channel, "payload" to payload)

    private fun StandInComputer.turn(vararg facts: Pair<String, Any>) =
        push("inf:firstmate:turn", mapOf("turn" to mapOf("id" to "turn-7", *facts)))

    /** The recorded newest message with no answer yet, as a turn that reads it leaves it. */
    private val unanswered: JsonElement get() = JsonObject(conversation["lastTurn"]!!.jsonObject + ("reply" to JsonNull))

    /** Home with an empty stage and the first mate working on the newest message. */
    private fun working(dark: Boolean = false, access: String = "full"): StandInComputer {
        val computer = StandInComputer(mapOf(PhoneRequest.`lastTurn`.raw to unanswered))
        inReach(computer, dark = dark, cards = JsonArray(emptyList()), access = access)
        computer.push("inf:event", mapOf("type" to "firstmate_state", "busy" to true))
        until { showing("last-turn") }
        return computer
    }

    private fun interrupts(computer: StandInComputer) = asked(computer, PhoneRequest.`interruptFirstmate`)
        .map { it["args"].list.single()["turnId"].text }

    private fun left(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getBoundsInRoot().left.value

    private fun pressesTheButton(dark: Boolean, look: String) {
        val computer = working(dark)
        assertFalse("No button until the computer offers it", showing("interrupt-first-mate"))
        computer.turn("offered" to true)
        until { showing("interrupt-first-mate") }
        compose.onNodeWithTag("interrupt-first-mate").assertIsEnabled()
            .assertContentDescriptionEquals(PhoneMessages.`commandFirstmateInterrupt`())
        assertTrue("The button stands just before send", left("interrupt-first-mate") < left("send-button"))
        picture("interrupt-offered-$look")

        compose.onNodeWithTag("message-input").performTextInput("Check the tide table")
        compose.onNodeWithTag("interrupt-first-mate").performClick()
        until { interrupts(computer).isNotEmpty() }
        assertEquals(listOf("turn-7"), interrupts(computer))

        computer.turn("offered" to true, "stopping" to true, "quietMinutes" to 4)
        until { compose.onNodeWithTag("interrupt-first-mate").fetchSemanticsNode().config.contains(SemanticsProperties.Disabled) }
        compose.onNodeWithTag("interrupt-first-mate").assertIsNotEnabled().assertContentDescriptionEquals(PhoneMessages.`shellInterrupting`())
        compose.onNodeWithTag("last-turn-reply", useUnmergedTree = true).assertTextEquals(PhoneMessages.`shellInterrupting`())
        assertFalse("A turn already stopping has no quiet line", showing("first-mate-quiet"))
        compose.onNodeWithTag("message-input").assertTextEquals("Check the tide table")
        picture("interrupt-stopping-$look")

        computer.push("inf:firstmate:turn", mapOf("turn" to null))
        until { !showing("interrupt-first-mate") }
    }

    @Test fun aPressNamesTheTurnAndKeepsTheDraft() = pressesTheButton(dark = false, look = "light")

    @Test fun aPressNamesTheTurnAndKeepsTheDraftInDark() = pressesTheButton(dark = true, look = "dark")

    /** The plan: where the hint and the button would touch, "the placeholder takes shorter words that fit". */
    @Test @Config(qualifiers = "w320dp-h640dp-xhdpi", fontScale = 1.3f) fun theHintStaysWholeBesideTheButton() {
        val computer = working()
        computer.turn("offered" to true)
        until { showing("interrupt-first-mate") }
        compose.onNodeWithText(PhoneMessages.`shellPromptMessageShortest`(), useUnmergedTree = true).assertIsDisplayed()
        assertFalse("The shorter hint is whole", wordsCut(PhoneMessages.`shellPromptMessageShortest`()))
        picture("interrupt-small-phone")
    }

    private fun quietLine(dark: Boolean, look: String) {
        val computer = working(dark)
        computer.turn("offered" to true, "quietMinutes" to 3)
        until { showing("first-mate-quiet") }
        compose.onNodeWithText("Your first mate has said nothing for 3 minutes.").assertIsDisplayed()
        picture("interrupt-quiet-$look")
        compose.onNodeWithTag("first-mate-quiet-interrupt").performClick()
        until { interrupts(computer).isNotEmpty() }
        assertEquals(listOf("turn-7"), interrupts(computer))
    }

    @Test fun aQuietFirstMateShowsALineWithInterrupt() = quietLine(dark = false, look = "light")

    @Test fun aQuietFirstMateShowsALineWithInterruptInDark() = quietLine(dark = true, look = "dark")

    private fun triesAgain(dark: Boolean, look: String) {
        val reading = conversation["interrupted"]
        val computer = StandInComputer(mapOf(
            PhoneRequest.`lastTurn`.raw to reading["lastTurn"]!!, PhoneRequest.`conversation`.raw to reading["strip"]!!,
        ))
        inReach(computer, dark = dark, cards = JsonArray(emptyList()))
        until { computer.answer(JsonArray(emptyList())); showing("try-again") }
        compose.onNodeWithTag("last-turn-reply", useUnmergedTree = true).assertTextEquals("Interrupted")
        picture("interrupted-$look")
        compose.onNodeWithTag("last-turn-reply", useUnmergedTree = true).performClick()
        until { computer.answer(JsonArray(emptyList())); showing("conversation-sheet") && showing("conversation-words") }
        picture("interrupted-conversation-$look")
        compose.onNode(hasTestTag("try-again") and hasAnyAncestor(hasTestTag("conversation-sheet")), useUnmergedTree = true).performClick()
        until { asked(computer, PhoneRequest.`tryAgain`).isNotEmpty() }
        assertEquals("ask-hung", asked(computer, PhoneRequest.`tryAgain`).single()["args"].list.single()["askId"].text)
    }

    @Test fun anInterruptedMessageOffersTryAgain() = triesAgain(dark = false, look = "light")

    @Test fun anInterruptedMessageOffersTryAgainInDark() = triesAgain(dark = true, look = "dark")

    /** The plan: a phone that may change nothing draws neither button, and still says the first mate is quiet. */
    @Test fun aPhoneThatMayChangeNothingOffersNoInterrupt() {
        val computer = working(access = "read")
        computer.turn("offered" to true, "quietMinutes" to 3)
        until { showing("first-mate-quiet") }
        assertFalse(showing("interrupt-first-mate"))
        assertFalse(showing("first-mate-quiet-interrupt"))
    }

    /**
     * docs/keyboard.md: Ctrl+C in the message box interrupts "before the button shows, too", a held key presses once, and
     * words chosen in the box are copied instead.
     */
    @Test fun ctrlCInTheMessageBoxInterruptsBeforeTheButtonShows() {
        val computer = working()
        computer.turn("offered" to false)
        focusTheBox()
        val window = (compose as AndroidComposeTestRule<*, *>).activity.window.decorView
        fun held(repeats: Int) {
            for (repeat in 0..repeats)
                window.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_C, repeat, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON))
            window.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_C, 0, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON))
            compose.waitForIdle()
        }
        compose.onNodeWithTag("message-input").performTextInput("Check the tide table")
        compose.onNodeWithTag("message-input").performTextInputSelection(TextRange(0, 5))
        held(0)
        compose.onNodeWithTag("message-input").performTextInputSelection(TextRange(20))
        assertFalse(showing("interrupt-first-mate"))
        held(3)
        until { interrupts(computer).isNotEmpty() }
        assertEquals("the chosen words were copied and the held key pressed once", listOf("turn-7"), interrupts(computer))
    }
}
