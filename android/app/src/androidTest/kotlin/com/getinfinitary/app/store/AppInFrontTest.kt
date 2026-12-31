package com.getinfinitary.app.store

import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import com.getinfinitary.app.MainActivity
import com.getinfinitary.app.journeys.CardNodes
import com.getinfinitary.app.journeys.tapWhenStill
import com.getinfinitary.kit.PhoneMessages as Words
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `store-dialog` part (scripts/android-test-plan.ts): the store capture goes on past a process of the emulator that
 * crashes between the capture's look at the front and its search for a card's words. The es-ES capture of the 4:3
 * foldable's outer screen in Android run 52598674016 failed as such a crash fails one: no search found the words for 15
 * seconds. That run kept no device log to name its own cause.
 *
 * Fixture: the app's own sample, and the crash dialog Android raises when the emulator's launcher crashes. Android shows
 * none for a second crash soon after, so a second run waits a few minutes or takes a new emulator, as each request does.
 * Completion: the words were found, went out of accessibility's reach under the dialog, and were found again.
 */
@RunWith(AndroidJUnit4::class)
class AppInFrontTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val launcher = "com.google.android.apps.nexuslauncher"

    // Android keeps an app's first crash to itself unless told to show it.
    @Before fun showsAFirstCrash() {
        device.executeShellCommand("settings put global show_first_crash_dialog 1")
    }

    @After fun keepsAFirstCrashQuiet() {
        device.executeShellCommand("settings delete global show_first_crash_dialog")
    }

    @Test fun findsACardsWordsPastADialogThatCameUpSinceTheAppWasInFront() {
        val front = AppInFront(compose)
        val words = Words.`phoneSampleCardPhotoBody`()
        front.await()
        compose.onNodeWithTag("open-sample").tapWhenStill(compose)
        compose.waitUntil(15_000) { compose.onNodeWithTag("card-sample-photo").isDisplayed() }
        assertTrue("The sample card's words are found", front.shows(words))

        device.executeShellCommand("am crash $launcher")
        val hidden = CardNodes.waitUntil(15_000) {
            front.focusedWindows().any { it.trimEnd().endsWith(" Application Error: $launcher}") } && !device.hasObject(By.text(words))
        }
        assertTrue("The launcher's crash dialog takes the card's words out of accessibility's reach: ${front.focusedWindows()}", hidden)

        val found = front.shows(words)
        assertTrue("The sample card's words are found past the launcher's crash dialog: ${front.focusedWindows()}", found)
    }
}
