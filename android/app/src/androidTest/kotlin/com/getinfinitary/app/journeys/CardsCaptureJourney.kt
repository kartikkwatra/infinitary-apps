package com.getinfinitary.app.journeys

import android.content.ClipData
import android.content.ClipboardManager
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import com.getinfinitary.kit.PhoneMessages
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-capture` part (scripts/android-test-plan.ts), what the iPhone's `testCardCapture` checks. The captain's ask
 * (INF-17658): "is the card body content able to make use of camera and microphone? (i want them to be able to do so" and
 * "similar to how a browser exposes those to a normal website, following web standard".
 *
 * Data: the disposable home's capture cards, whose code is standard web code that a website and the desktop's card
 * run unchanged (tests/helpers/phoneCapture.ts), over the emulator's own drawn camera and its microphone, which hears
 * nothing. A real camera or microphone and the device's lock are left to a person with a device.
 * Completion: nothing opens before Allow and Android's own question; the card draws the pictures and records the sound;
 * a chip with its own Stop shows while the row is scrolled out of sight; the row's menu changes the camera and the
 * capture goes on; Stop, a ringing phone, the page behind the app, another tab, a sheet and a revised card each end it,
 * and nothing but a press starts it again; a call takes the microphone and leaves the camera, and goes on
 * while a card starts to capture or plays until another app takes the sound; what a card heard leaves
 * only from a press, and words typed on the on-screen keyboard or pasted are one; a card's own Play plays; and a card that
 * asks as it loads, beside the shown one or in front, draws its row.
 */
@RunWith(AndroidJUnit4::class)
class CardsCaptureJourney : CardBodyJourney() {
    // One test: the join link works once, so every step reads the one home the first step joined.
    @Test fun cardUsesTheCameraAndMicrophone() {
        launchFresh()
        join()
        val cards = home("capture-cards")
        val (game, sender, player) = listOf("game", "sender", "player").map(cards::getString)
        showCard(game)
        says("ready: yes")

        // Refused, the card hears a website's own error; Allow opens nothing until Android has its answer too.
        start()
        picture("capture-asks")
        tap(NOT_NOW)
        says("start: NotAllowedError")
        assertTrue("The row stayed after Not now\n${dump()}", waitForGone(ALLOW))
        // Not now stands until the card is opened again.
        showCard(player)
        showCard(game)
        start()
        tap(ALLOW)
        repeat(2) { requireVisible(By.res(SYSTEM_ALLOW), "Android's question for each device", 20_000).tapWhenStill() }
        on(PhoneMessages.`captureOnBoth`())
        for (fact in listOf("start: audio live, video live", "camera permission: granted", "canvas: drawn", "sound starts: running", "recorder: recorded", "checks: done"))
            says(fact)
        CardNodes.toTop(device)
        picture("capture-on")

        // Out of sight the row's place is taken by the chip.
        val (across, tall) = device.displayWidth / 2 to device.displayHeight
        device.swipe(across, tall * 3 / 4, across, tall / 4, 30)
        requireVisible(By.res("capture-chip"), "the chip while the row is out of sight")
        requireVisible(By.res("capture-chip-stop"), "the chip's own Stop")
        picture("capture-chip")
        CardNodes.toTop(device)
        assertTrue("The chip stayed beside the row\n${dump()}", waitForGone(By.res("capture-chip")))

        // The row's menu stands over the card and ends nothing, and another camera takes the first one's place.
        tap(By.res("capture-pick-camera"))
        tap(By.res("capture-pick-camera-1"))
        assertTrue("The menu stayed open\n${dump()}", waitForGone(By.res("capture-pick-camera-1")))
        CardNodes.staysTrue(LOOKED_AGAIN_MS, "The row's menu ended the capture") { exists(STOP) }
        on(PhoneMessages.`captureOnBoth`())
        requireVisible(STOP, "Stop, still on after another camera")
        tap(STOP)
        over()

        // Allowed once by Android, the card still asks each time; another tab, a sheet, a ringing phone, the app left and a
        // revision each end it.
        again()
        tab("tasks")
        tab("home")
        over()
        again()
        chromeBack()
        tap(By.res("settings-button"))
        requireVisible(By.res("settings-sheet"), "Settings over the card")
        back()
        assertTrue("Settings stayed open\n${dump()}", waitForGone(By.res("settings-sheet")))
        over()
        again()
        ring(true)
        over()
        ring(false)
        again()
        device.pressHome()
        waitForStop()
        bringBack()
        over()
        again()
        home("capture-revise-card")
        says("Second round.")
        over(told = false)

        // A call has the microphone while it lasts, and only a press gives it back.
        again()
        home("call-voice-picked")
        chromeBack()
        tap(By.res("call-start"))
        on(PhoneMessages.`captureCallBoth`())
        picture("capture-call")
        tap(By.res("call-end"))
        on(PhoneMessages.`captureFreeBoth`())
        tap(By.res("capture-microphone"))
        on(PhoneMessages.`captureOnBoth`())
        tap(STOP)

        // A card that starts to capture during a call leaves the call on; another app that takes the sound ends it.
        call()
        start()
        tap(ALLOW)
        on(PhoneMessages.`captureCallBoth`())
        CardNodes.staysTrue(CALL_HOLDS_MS, "The card's capture ended the call, or its row lost it") { exists(CALL_TIME) && exists(IN_CALL) }
        picture("capture-in-call")
        val otherApp = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setOnAudioFocusChangeListener {}.build()
        audio.requestAudioFocus(otherApp)
        on(PhoneMessages.`captureFreeBoth`())
        assertTrue("The call outlived another app taking the sound\n${dump()}", waitForGone(CALL_TIME))
        audio.abandonAudioFocusRequest(otherApp)
        tap(STOP)

        // The card's own code sends nothing it heard; a press on its button does.
        showCard(sender)
        press("Start listening")
        tap(ALLOW)
        says("alone refused")
        assertEquals("What the card heard left with no press", 0, calls())
        typeOnTheKeyboard()
        CardNodes.toTop(device)
        tap(STOP)

        showCard(player)
        says("sound before a press: held")
        says("sound in a frame it makes: held")
        press("Play the clip")
        says("sound: running")
        says("video: playing, press 1")
        call()
        press("Play the clip")
        says("video: playing, press 2")
        CardNodes.staysTrue(CALL_HOLDS_MS, "The card's clip ended the call") { exists(CALL_TIME) }
        chromeBack()
        tap(By.res("call-end"))

        // A card that asks as it loads, next to the newest card: it draws its row as it comes to the front, and again once
        // revised there.
        showCard(sender)
        val early = home("capture-early-card").getString("title")
        showCard(early)
        requireVisible(ALLOW, "the row of a card that asked beside the shown one", 15_000)
        tap(NOT_NOW)
        says("early: NotAllowedError")
        // Not now stands for a revision too, until the card is opened again.
        showCard(player)
        showCard(early)
        home("capture-early-card")
        says("early: waiting")
        tap(ALLOW)
        says("early: opened")
        tap(STOP)

        showCard(sender)
        press("Send what it heard")
        assertTrue("The choice never closed the card\n${dump()}", waitForGone(By.res("card-title").text(sender), 15_000))
        assertEquals("The press sends the card's choice", 1, calls())
    }

    /** On a call whose sound is open. */
    private fun call() {
        chromeBack()
        tap(By.res("call-start"))
        requireVisible(CALL_TIME, "the call's time", 20_000)
    }

    private val audio get() = instrumentation.targetContext.getSystemService(AudioManager::class.java)

    /** The phone's sound as it stands while a call rings out loud, which the phone's own app sets the same way. */
    private fun ring(rings: Boolean) {
        audio.mode = if (rings) AudioManager.MODE_RINGTONE else AudioManager.MODE_NORMAL
    }

    /**
     * Types with taps on the drawn keyboard, whose words reach the page through its input connection and no key, then pastes
     * from the field's menu. A touch in the page stands for five seconds, so each comes after it and is kept only as a
     * press of its own.
     */
    private fun typeOnTheKeyboard() {
        val field = { CardNodes.topmost(instrumentation).firstOrNull { it.id == "tune" && !it.bounds.isEmpty } }
        val bounds = CardNodes.readUntil(15_000) { CardNodes.reveal(device) { field()?.bounds } }
            ?: throw AssertionError("The card never drew its field\n${CardNodes.tree(instrumentation)}")
        // Copied this early, Android's own note of it, which stands over a small screen's field, is gone before the paste.
        instrumentation.targetContext.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("tune", "wave"))
        device.tapWhenStill(bounds.centerX(), bounds.centerY())
        assertTrue("The keyboard never came up\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
        val kept = { home("capture-cards", method = "GET").getString("tune") }
        CardNodes.staysTrue(PRESS_IS_OVER_MS, "The computer kept words nobody typed", 1_000) { kept().isEmpty() }
        val keys = CardNodes.keyboard(instrumentation)!!
        repeat(3) { device.tapWhenStill(keys.centerX(), keys.top + keys.height() * 2 / 5) }
        eventually("The computer never kept what was typed", 10_000) { kept().isNotEmpty() }
        // A menu's Paste writes into the page with no key, no finger on the page and nothing from the keyboard.
        assertTrue("Android's own note of what was copied stayed over the field", waitForGone(By.res(COPIED_NOTE), 20_000))
        val typed = field()?.bounds ?: throw AssertionError("The field left the screen\n${CardNodes.tree(instrumentation)}")
        device.swipe(typed.left + typed.width() / 8, typed.centerY(), typed.left + typed.width() / 8, typed.centerY(), LONG_PRESS_STEPS)
        val paste = requireVisible(By.text("Paste"), "Paste in the field's menu")
        CardNodes.staysTrue(PRESS_IS_OVER_MS, "The computer kept a paste nobody pressed", 1_000) { "wave" !in kept() }
        paste.tapWhenStill()
        eventually("The computer never kept what was pasted", 10_000) { "wave" in kept() }
        back()
        assertTrue("The keyboard stayed up\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) == null })
    }

    private fun calls(): Int = home("capture-cards", method = "GET").getJSONArray("calls").length()

    /** Words the shown card's own code drew, which one text of many lines holds. */
    private fun says(words: String) {
        eventually("The card never said $words", 30_000) { bodyTexts().any { words in it } }
    }

    private fun press(name: String) {
        val button = { CardNodes.topmost(instrumentation).firstOrNull { it.className == "Button" && it.label == name && !it.bounds.isEmpty } }
        val bounds = CardNodes.readUntil(15_000) { CardNodes.reveal(device) { button()?.bounds } }
            ?: throw AssertionError("The card never drew $name\n${CardNodes.tree(instrumentation)}")
        device.tapWhenStill(bounds.centerX(), bounds.centerY())
    }

    private fun start() {
        press("Start camera and microphone")
        requireVisible(By.res("capture-words").text(PhoneMessages.`captureAsksBoth`()), "the row that asks")
        requireAbsent(STOP, "Nothing is on before Allow")
    }

    private fun again() {
        start()
        tap(ALLOW)
        on(PhoneMessages.`captureOnBoth`())
    }

    private fun on(words: String) = requireVisible(By.res("capture-words").text(words), "the row saying $words", 20_000)

    private fun over(told: Boolean = true) {
        assertTrue("The row still says it is on\n${dump()}", waitForGone(STOP))
        requireAbsent(By.res("capture-chip"), "The chip outlived the capture")
        if (told) says("video ended")
    }

    private companion object {
        val ALLOW = By.res("capture-allow")
        val NOT_NOW = By.res("capture-not-now")
        val STOP = By.res("capture-stop-button")
        val CALL_TIME = By.res("call-time")
        val IN_CALL = By.res("capture-words").text(PhoneMessages.`captureCallBoth`())
        /** The call ended a third of a second after a page took the sound. */
        const val CALL_HOLDS_MS = 5_000L
        /** Past the look at what covers the card, four times a second, which would have ended the capture by now. */
        const val LOOKED_AGAIN_MS = 1_000L
        const val PRESS_IS_OVER_MS = 6_000L
        const val LONG_PRESS_STEPS = 200
        const val COPIED_NOTE = "com.android.systemui:id/clipboard_ui"
        const val SYSTEM_ALLOW = "com.android.permissioncontroller:id/permission_allow_foreground_only_button"
    }
}
