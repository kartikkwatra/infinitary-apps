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
internal class AppInFront(private val compose: ComposeTestRule? = null) {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)

    fun await() {
        val there = if (compose == null) CardNodes.waitUntil(15_000, 200, test = look()) else try {
            // Under a Compose rule the app draws as the rule's own clock moves on, which its wait does.
            compose.waitUntil(15_000, look())
            true
        } catch (_: ComposeTimeoutException) {
            false
        }
        if (!there) throw AssertionError("The app is not in front: ${device.currentPackageName}; ${focusedWindows()}")
    }

    /** Whether accessibility finds `words` on the screen within 15 seconds, past any dialog that comes up meanwhile. */
    fun shows(words: String): Boolean = holds(15_000) { device.hasObject(By.text(words)) }

    /** Whether `test` comes to hold with the app in front, past any dialog that comes up meanwhile. */
    fun holds(timeout: Long, test: () -> Boolean): Boolean {
        val inFront = look()
        return CardNodes.waitUntil(timeout, 200, tolerateRedraw = true) { inFront() && test() }
    }

    /**
     * Clears what the emulator left over the home screen, before a journey presses Home:
     * - A crash or ANR dialog of the first boot. Home closes it as its Close app does, which ends the System UI or
     *   launcher it names: its taskbar then stays over the app, and the app's window can stay black.
     * - The lock screen, which a fold brings up some time after the console answered it.
     */
    fun clearTheWay() {
        val dialogs = { device.executeShellCommand("dumpsys window windows").lineSequence().filter { DIALOG.containsMatchIn(it) }.toList() }
        val passed = CardNodes.waitUntil(30_000, 200) { dialogs().isEmpty().also { if (!it) passDialog() } }
        if (!passed) throw AssertionError("The emulator's dialogs stayed: ${dialogs()}")
        val unlocked = CardNodes.waitUntil(30_000, 500) {
            (!device.executeShellCommand("dumpsys window displays").contains("isKeyguardShowing=true"))
                .also { if (!it) device.executeShellCommand("wm dismiss-keyguard") }
        }
        if (!unlocked) throw AssertionError("The lock screen stayed: ${focusedWindows()}")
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
            passDialog()
            false
        }
    }

    /** Presses the emulator's dialog in front, if there is one, out of the way. */
    private fun passDialog() {
        val dialog = EmulatorDialog.inFront(focusedWindows()) ?: return
        // An emulator process can recover while Android is reporting the window that owns its dialog.
        try {
            device.findObject(By.res("android", dialog.button))?.tapWhenStill() ?: return
        } catch (_: StaleObjectException) {
            return
        }
        println("Dismissed the hosted emulator's ${dialog.process} dialog before capture")
    }

    private companion object {
        val DIALOG = Regex("""Window\{\S+ \S+ Application (Not Responding|Error): """)
    }
}
