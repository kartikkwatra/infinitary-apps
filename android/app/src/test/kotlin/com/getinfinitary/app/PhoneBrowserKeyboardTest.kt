package com.getinfinitary.app

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The app took the keyboard down itself in the browser journey, reading two things as the person's own hide: Android
 * told it of a Hide keyboard press only after the next Show keyboard, and Android called a keyboard hidden for a moment
 * while it opened, 23 ms after it came in one device log.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class PhoneBrowserKeyboardTest {
    @get:Rule val compose = createComposeRule()

    private var up by mutableStateOf(false)
    private var wanted by mutableStateOf(false)
    private var asked by mutableStateOf(0)

    @Before fun screen() = compose.setContent { KeyboardLeaves(up, wanted, asked) { wanted = false } }

    private fun then(change: () -> Unit) {
        change()
        compose.waitForIdle()
    }

    private fun shown() {
        then { wanted = true }
        then { up = true }
    }

    @Test fun showPressedBeforeTheHideIsHeardKeepsTheKeyboard() {
        shown()
        then { wanted = false }
        then { wanted = true }
        then { up = false }
        compose.mainClock.advanceTimeBy(600)
        then { up = true }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertTrue("The last hide turned the keyboard off again", wanted)
    }

    @Test fun aKeyboardCalledHiddenWhileItOpensIsStillWanted() {
        shown()
        then { up = false }
        compose.mainClock.advanceTimeBy(1_700)
        then { up = true }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertTrue("A keyboard still opening was taken for one the person hid", wanted)
    }

    /** The person hides the keyboard with Back and taps the field again before the wait for its return ends. */
    @Test fun aKeyboardAskedForAgainAfterAHideGetsTheWholeWait() {
        shown()
        then { up = false }
        compose.mainClock.advanceTimeBy(1_500)
        then { asked++ }
        compose.mainClock.advanceTimeBy(700)
        then { up = true }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertTrue("The wait for the hidden keyboard turned off the one asked for since", wanted)
    }

    @Test fun aKeyboardThePersonHidIsNoLongerWanted() {
        shown()
        then { up = false }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertFalse("The button still offers to hide a keyboard the person hid", wanted)
    }

    @Test fun aKeyboardThatNeverComesBackIsNoLongerWanted() {
        shown()
        then { wanted = false }
        then { wanted = true }
        then { up = false }
        compose.mainClock.advanceTimeBy(2 * KEYBOARD_RETURNS_MS)
        compose.waitForIdle()
        assertFalse("The button offers to hide a keyboard that never came", wanted)
    }
}
