package com.getinfinitary.app.store

import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import com.getinfinitary.app.journeys.CardNodes
import com.getinfinitary.app.journeys.tapWhenStill
import com.getinfinitary.kit.EmulatorDialog

/**
 * Keeps the app in front of a hosted emulator's own windows. The emulator's processes can raise a crash or ANR dialog at
 * any moment, and while one shows, Android leaves the app's windows out of what accessibility reads: a card's words are
 * then on the screen and in no search. So a wait on such a search looks for a dialog each time it searches.
 */
internal class AppInFront(private val compose: ComposeTestRule) {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    fun await() {
        try {
            compose.waitUntil(15_000, look())
        } catch (error: ComposeTimeoutException) {
            throw AssertionError("The sample is not in front: ${device.currentPackageName}; ${focusedWindows()}", error)
        }
    }

    /** Whether accessibility finds `words` on the screen within 15 seconds, past any dialog that comes up meanwhile. */
    fun shows(words: String): Boolean {
        val inFront = look()
        return CardNodes.waitUntil(15_000, 200) { inFront() && device.hasObject(By.text(words)) }
    }

    fun focusedWindows(): List<String> = device.executeShellCommand("dumpsys window displays")
        .lineSequence().filter { "mCurrentFocus=" in it }.toList()

    /** One wait's look at the front: each call answers whether the app is there, and otherwise moves one window out of its way. */
    private fun look(): () -> Boolean {
        val app = instrumentation.targetContext.packageName
        var clearedShade = false
        return look@{
            // Android's crash and ANR dialogs both have Close app; only the hosted emulator's own are passed, never the app's.
            if (!device.hasObject(By.res("android", "aerr_close"))) {
                val foreground = device.currentPackageName
                if (!clearedShade && foreground == "com.android.systemui" &&
                    focusedWindows().any { it.trimEnd().endsWith(" NotificationShade}") }
                ) {
                    // The cover screen can restore System UI's shade when it takes over from the inner display.
                    device.executeShellCommand("wm dismiss-keyguard")
                    device.executeShellCommand("cmd statusbar collapse")
                    clearedShade = true
                }
                return@look foreground == app
            }
            val dialog = EmulatorDialog.inFront(focusedWindows()) ?: return@look false
            // An emulator process can recover while Android is reporting the window that owns its dialog.
            try {
                device.findObject(By.res("android", dialog.button))?.tapWhenStill() ?: return@look false
                println("Dismissed the hosted emulator's ${dialog.process} dialog before capture")
            } catch (_: StaleObjectException) {
                return@look false
            }
            false
        }
    }
}
