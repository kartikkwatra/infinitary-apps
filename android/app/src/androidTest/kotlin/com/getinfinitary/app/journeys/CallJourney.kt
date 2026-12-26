package com.getinfinitary.app.journeys

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import com.getinfinitary.app.PhoneCallPlayer
import com.getinfinitary.app.PhoneCallSound
import com.getinfinitary.app.phoneCallSound
import com.getinfinitary.kit.PhoneCallAudio
import com.getinfinitary.kit.PhoneCallOpening
import com.getinfinitary.kit.PhoneCallOutput
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.PI
import kotlin.math.sin

/**
 * The `call` part (scripts/android-test-plan.ts), what the iPhone's `testCallTheFirstMate` checks: calls on the phone,
 * from the approved call plan, where the person's phone and tablet "start the same call with the home computer's first
 * mate, using the live voice model picked on the home computer", and it "should feel like a phone call with the first
 * mate", which knows "what card I'm looking at".
 *
 * Data: the test home with Grok Voice picked, whose voice is the stand-in for xAI's realtime address
 * (tests/helpers/phoneCall.ts), and two first mate cards. The captain's speech is a steady tone this journey hands the
 * app in place of its microphone, until the last call, which opens the emulator's own; what the voice says is fixed, so
 * this shows what the phone and its computer send and draw, never what a real voice says or how a room sounds.
 * Completion: Android's microphone question, refused and then allowed; the voice hears the tone and reads the card in
 * front; the words, the mute, the spoken message and each end show on the phone; no call is left open at the voice; and
 * Android's output has played by the time a call's sound counts as open.
 */
@RunWith(AndroidJUnit4::class)
class CallJourney : TalkJourney() {
    @After fun ownSoundAgain() { phoneCallSound = ::PhoneCallSound }

    @Test fun callsTheFirstMate() {
        phoneCallSound = { _, ask -> Tone(ask) }
        launchJoined()
        val other = home("call-card").getString("title")
        showCard(JOIN_CARD)

        // With no voice picked on the computer, the line says where to pick one, and the microphone is not asked for.
        home("call-voice-unpicked")
        appearances("call-start", START, "the Call button")
        tap(START)
        callProblem(PhoneMessages.`phoneCallNoModel`("Test Mac mini"))
        picture("call-no-voice")
        home("call-voice-picked")

        microphoneRefusedThenAllowed()
        callIsOn()
        requireAbsent(By.res("call-problem"), "Calling again takes the line away")
        requireAbsent(START, "One call at a time: the Call button is gone while one is on")
        callReads("The voice knows the card in front and hears the phone") { it.opened == 1 && JOIN_CARD in it.instructions && it.loud > 0 }

        // What is said shows as the newest lines above the box.
        home("call-heard", body = "Which card needs me first?")
        requireWords(By.res("call-caption-you"), "Which card needs me first?", "The captain's words on the call")
        home("call-say", body = "The harbour card does.")
        requireWords(By.res("call-caption-mate"), "The harbour card does.", "The first mate's words on the call")
        appearances("call-live", By.res("call-row"), "the call's row")

        // Another card in front is the one the voice knows now.
        showCard(other)
        callReads("The voice knows the card now in front") { other in it.instructions && JOIN_CARD !in it.instructions }

        muteAndOpen()
        callElsewhere()

        // A request said aloud becomes a message marked as spoken.
        home("call-ask", body = "Name it North Harbour")
        requireWords(By.res("last-turn-you"), "Name it North Harbour", "The spoken request as the last turn", 30_000)
        requireVisible(By.res("spoken-mark").desc(PhoneMessages.`phoneCallSpoken`()), "the mark that it was spoken")
        picture("call-spoken-message")

        // End closes the phone's sound and the voice, and says nothing about it.
        tap(By.res("call-end"))
        callIsOver()
        requireAbsent(By.res("call-problem"), "Ending a call is no problem to report")
        callReads("The voice is closed") { it.closed == 1 }

        callEndsItself()
        callFromKeys()
        callFromAnEmptyHome()
        callThroughThePhonesOwnSound()
    }

    /** Android's own question: refused, the line says where to allow it and nothing reaches the voice; then allowed. */
    private fun microphoneRefusedThenAllowed() {
        tap(By.res("call-problem-action"))
        answerMicrophone(DENY)
        callProblem(PhoneMessages.`phoneCallMicrophoneOff`())
        requireWords(By.res("call-problem-action"), PhoneMessages.`phoneCallOpenSettings`(), "The line's button")
        picture("call-no-microphone")
        requireThat(callState().opened == 0, "A phone that keeps its microphone shut opens no call")
        tap(START)
        answerMicrophone(ALLOW)
    }

    /** The question's window can show before touches reach it, and Android drops a tap sent then (`AlertJourney`). */
    private fun answerMicrophone(answer: String) {
        requireVisible(By.res(answer), "Android's microphone question")
        requireSoon("Android's microphone question never closed") {
            device.findObject(By.res(answer))?.tapWhenStill()
            waitForGone(By.res(answer), 2_000)
        }
    }

    /** The row in the message box counts the call's time, so the voice has answered and the sound is open. */
    private fun callIsOn() {
        requireVisible(By.res("call-time"), "the call's time", 20_000)
        requireVisible(By.res("call-row"), "the call's row")
    }

    private fun callIsOver() {
        requireThat(waitForGone(By.res("call-row")), "The call's row never left")
        requireVisible(START, "the Call button, back")
    }

    private fun callProblem(words: String) {
        requireWords(By.res("call-problem"), words, "The line under the message box", 35_000)
        // The line and the row change in one frame, but the accessibility tree hears of them one at a time.
        requireThat(waitForGone(By.res("call-row")), "A call is still on under \"$words\"")
    }

    /** Mute sends the voice no more speech until the microphone is opened again. */
    private fun muteAndOpen() {
        tap(MUTE)
        requireVisible(By.res("call-mute").checked(true), "Mute, read as on")
        requireWords(By.res("call-words"), PhoneMessages.`phoneCallMuted`(), "The muted call's row")
        picture("call-muted")
        // A second of silence follows the last speech, then nothing: two looks a second apart read the same count.
        var before = -1
        callReads("A muted phone stops sending") { now -> (now.pieces == before).also { before = now.pieces } }
        val muted = callState()
        tap(MUTE)
        callReads("The voice hears the phone again") { it.loud > muted.loud }
    }

    /** Where the message box is out of sight, the chip carries the call. A wide window always shows Home's own row. */
    private fun callElsewhere() {
        if (isWide()) return
        tab("tasks")
        requireVisible(CHIP, "the call's chip on Tasks")
        for (part in listOf("call-time", "call-mute", "call-end")) requireVisible(By.res("call-chip").hasDescendant(By.res(part)), "$part in the chip")
        appearances("call-elsewhere", CHIP, "the call's chip")
        tab("home")
        requireThat(waitForGone(CHIP), "Home's own row stands for the call")
        requireVisible(By.res("call-row"), "the call's row, back on Home")
    }

    /**
     * Each end the captain did not ask for says so, and closes the voice: the voice's own, leaving the app, and a lost
     * connection.
     */
    private fun callEndsItself() {
        tap(START)
        callIsOn()
        home("call-hang-up")
        callProblem(PhoneMessages.`phoneCallDropped`())
        picture("call-dropped")

        tap(By.res("call-problem-action"))
        callIsOn()
        device.pressHome()
        waitForStop()
        callReads("Leaving the app closes the voice") { it.opened == 3 && it.closed == 3 }
        bringBack()
        reach()
        callProblem(PhoneMessages.`phoneCallLeft`())

        tap(By.res("call-problem-action"))
        callIsOn()
        home("offline")
        callProblem(PhoneMessages.`phoneCallDropped`())
        home("online")
        requireThat(waitForGone(By.res("reach-line"), OUT_OF_REACH_MS), "The app never came back in reach")
        callReads("A lost phone closes the voice") { it.opened == 4 && it.closed == 4 }
    }

    /** A keyboard's keys start, mute and end a call, from any tab while one is on. */
    private fun callFromKeys() {
        requireVisible(START, "the Call button, back in reach", 20_000)
        device.pressKeyCode(KeyEvent.KEYCODE_C, CTRL_ALT)
        callIsOn()
        if (!isWide()) tab("tasks")
        device.pressKeyCode(KeyEvent.KEYCODE_U, CTRL_ALT)
        requireVisible(By.res("call-mute").checked(true), "Mute from the keys, read as on")
        device.pressKeyCode(KeyEvent.KEYCODE_C, CTRL_ALT)
        requireThat(waitForGone(By.res("call-time")), "The keys never ended the call")
        if (!isWide()) tab("home")
        callIsOver()
        callReads("The voice is closed") { it.opened == 5 && it.closed == 5 }
    }

    /** With no card up the first mate is in sight, and listens for as long as the call is on, as on the desktop. */
    private fun callFromAnEmptyHome() {
        home("character-fixture")
        requireCharacter("idle", 20_000)
        tap(START)
        callIsOn()
        requireCharacter("listening", 20_000)
        appearances("call-home", By.res("call-row"), "the call's row")
        tap(By.res("call-end"))
        callIsOver()
        requireCharacter("idle", 20_000)
        callReads("The voice is closed") { it.opened == 6 && it.closed == 6 }
    }

    /** The app's own microphone and loudspeaker open and close on Android, and what the microphone hears is sent. */
    private fun callThroughThePhonesOwnSound() {
        phoneCallSound = ::PhoneCallSound
        val before = callState()
        tap(START)
        callIsOn()
        home("call-say", body = "Aye.")
        requireWords(By.res("call-caption-mate"), "Aye.", "The first mate's words on the call")
        callReads("The phone's own microphone is sent") { it.pieces >= before.pieces + 10 }
        tap(By.res("call-end"))
        callIsOver()
        callReads("The voice is closed") { it.opened == 7 && it.closed == 7 }
        theOutputHasPlayedOnceTheSoundCountsAsOpen()
    }

    /** The wait a call comes on after, over the app's own player: the call above shows only that one came on. */
    private fun theOutputHasPlayedOnceTheSoundCountsAsOpen() {
        val player = PhoneCallPlayer()
        try {
            player.track.play()
            PhoneCallOpening.awaitSound(player, over = { false }, now = SystemClock::elapsedRealtime, rest = Thread::sleep)
            val played = player.played()
            Log.i("CallJourney", "The sound counted as open once the output had played ${played ?: "an unknown number of"} frames")
            requireThat(played != null && played > 0, "The sound counted as open before Android's output had played: $played")
        } finally {
            player.track.release()
        }
    }

    private class CallState(val opened: Int, val closed: Int, val pieces: Int, val loud: Int, val instructions: String) {
        override fun toString() = "opened $opened, closed $closed, pieces $pieces, loud $loud, told:\n$instructions"
    }

    private fun callState(): CallState = home("call-state", method = "GET")
        .let { CallState(it.getInt("opened"), it.getInt("closed"), it.getInt("pieces"), it.getInt("loud"), it.getString("instructions")) }

    /** Reads the computer's side of the call once a second until it holds. */
    private fun callReads(what: String, holds: (CallState) -> Boolean) {
        val state = CardNodes.observe(20_000, ::callState, 1_000, holds)
        requireThat(holds(state), "$what: $state")
    }

    /** The captain's speech as one steady tone, and a loudspeaker that plays to nobody; the microphone's question is Android's own. */
    private class Tone(private val ask: suspend () -> Boolean) : PhoneCallAudio {
        private val main = Handler(Looper.getMainLooper())
        private var playedOutAt = 0L

        override suspend fun allowed() = ask()
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {
            val rate = PhoneContract.callAudioInRate
            val piece = FloatArray(rate / 10) { (0.2 * sin(it * 2 * PI * 220 / rate)).toFloat() }
            main.post(object : Runnable {
                override fun run() { main.postDelayed(this, 100); hear(piece) }
            })
        }
        override fun play(pcm: ByteArray) {
            playedOutAt = maxOf(playedOutAt, SystemClock.elapsedRealtime()) + pcm.size / 2 * 1000L / PhoneContract.callAudioOutRate
        }
        override fun cut() { playedOutAt = 0 }
        override fun stop() { main.removeCallbacksAndMessages(null); playedOutAt = 0 }
        override val speaking get() = SystemClock.elapsedRealtime() < playedOutAt
        override val level get() = if (speaking) 0.5 else 0.0
    }

    private companion object {
        const val CTRL_ALT = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON or KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON
        const val ALLOW = "com.android.permissioncontroller:id/permission_allow_foreground_only_button"
        const val DENY = "com.android.permissioncontroller:id/permission_deny_button"
        val START: BySelector = By.res("call-start")
        val MUTE: BySelector = By.res("call-mute")
        val CHIP: BySelector = By.res("call-chip")
    }
}
