package com.getinfinitary.app

import android.app.Application
import android.provider.Settings
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureScreenRoboImage
import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A person found the ask after joining confusing, since it said the computer seals each card "for this" phone's own
 * Settings name: it now says the notifications are end-to-end encrypted and what that means for them, and calls the
 * phone this phone, since a translation cannot fit a name a person chose into its grammar.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CardAlertAskTest : PhoneScreenFixture() {
    private fun ask(dark: Boolean): String {
        Settings.Global.putString(context.contentResolver, Settings.Global.DEVICE_NAME, PHONE_NAME)
        compose.setContent { PhoneLook(dark = dark) { CardAlertAskDialog("xps") {} } }
        compose.waitForIdle()
        return compose.onNodeWithTag("push-ask-line", useUnmergedTree = true).fetchSemanticsNode()
            .config[SemanticsProperties.Text].joinToString("") { it.text }
    }

    private fun dialogPicture(name: String) = captureScreenRoboImage(File("build/outputs/roborazzi", "$name.png").path)

    @Test fun theAskSaysOnlyThisPhoneCanReadTheNotifications() {
        val line = ask(dark = false)
        assertTrue(line, line.startsWith("xps sends this phone a notification"))
        assertTrue(line, "end-to-end encrypted, so only this phone can read them" in line)
        assertTrue(line, "Infinitary Labs and Google can tell a notification arrived, but never what it says" in line)
        assertFalse(line, PHONE_NAME in line)
        dialogPicture("push-ask-light")
    }

    @Test @Config(qualifiers = "+night") fun theAskInDark() {
        ask(dark = true)
        dialogPicture("push-ask-dark")
    }

    private companion object {
        const val PHONE_NAME = "Ada’s Galaxy S24"
    }
}
