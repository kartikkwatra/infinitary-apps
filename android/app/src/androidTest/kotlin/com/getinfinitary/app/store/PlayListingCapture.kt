package com.getinfinitary.app.store

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.KeyEvent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.printToString
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.getinfinitary.app.MainActivity
import com.getinfinitary.app.R
import com.getinfinitary.app.journeys.CardNodes
import com.getinfinitary.app.journeys.tapWhenStill
import com.getinfinitary.kit.PhoneMessages as Words
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The Play listing uses the installed app's own sample and catalog, without a join or a test home. */
@RunWith(AndroidJUnit4::class)
class PlayListingCapture {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val front = AppInFront(compose)

    @Test fun capture() = try {
        pictures()
    } catch (failure: Throwable) {
        // The rule closes the activity as the test ends, so only the test can keep the screen it failed on.
        val out = File(instrumentation.targetContext.filesDir, "play-failure").apply { mkdirs() }
        fun keep(name: String, write: (File) -> Unit) = runCatching { write(File(out, name)) }.onFailure(failure::addSuppressed)
        keep("screen.png") { file -> file.outputStream().use { screen().compress(Bitmap.CompressFormat.PNG, 100, it) } }
        keep("nodes.txt") { it.writeText(CardNodes.describe(CardNodes.read(instrumentation))) }
        keep("compose.txt") { it.writeText(compose.onAllNodes(isRoot(), useUnmergedTree = true).printToString(Int.MAX_VALUE)) }
        throw failure
    }

    private fun pictures() {
        assertEquals(args.getString("catalogLanguage"), compose.activity.getString(R.string.catalog_language))
        val shape = requireNotNull(args.getString("listingShape"))
        front.await()
        shown("open-sample").tapWhenStill(compose)
        shown("card-sample-photo")
        when (shape) {
            "phone" -> {
                photo("01-choice", "card-sample-photo", Words.`phoneSampleCardPhotoTitle`())
                nextCard()
                photo("02-decision", "card-sample-friday", Words.`phoneSampleCardFridayTitle`())
                nextCard()
                photo("03-update", "card-sample-swap", Words.`phoneSampleCardSwapTitle`())
                key(KeyEvent.KEYCODE_2)
                photo("04-tasks", "task-sample-3", Words.`phoneTabTasks`())
                shown("task-sample-3").tapWhenStill(compose)
                photo("05-task-record", "record-tabs", Words.`phoneSampleTaskNewsletter`())
                openActivity("tab-activity")
                photo("06-activity", "activity-text", Words.`phoneTabActivity`())
                key(KeyEvent.KEYCODE_I)
                photo("07-computer", "home-name", Words.`phoneAppYourComputer`())
                key(KeyEvent.KEYCODE_ESCAPE, 0)
                shown("settings-button").tapWhenStill(compose)
                // Community's row arrives once its page is built and moves the switch above it; a press under way as it
                // lands is dropped (INF-21809).
                shown("settings-community")
                // Settings opens on its First mate side; Appearance is on the This phone side.
                shown("settings-side-phone").tapWhenStill(compose)
                shown("settings-appearance").tapWhenStill(compose)
                photo("08-settings", "phone-theme", Words.`phoneSettingsAppearance`())
            }
            "tablet" -> {
                if (compose.onAllNodesWithTag("phone-sidebar").fetchSemanticsNodes().isNotEmpty()) {
                    shown("toggle-phone-panels").tapWhenStill(compose)
                }
                photo("01-choice", "card-sample-photo", Words.`phoneSampleCardPhotoTitle`())
                showTasksWithCard()
                photo("02-tasks", "task-sample-3", Words.`phoneTabTasks`())
                shown("task-sample-3").tapWhenStill(compose)
                photo("03-task-record", "record-tabs", Words.`phoneSampleTaskNewsletter`())
                openActivity("sidebar-tab-activity")
                photo("04-activity", "activity-text", Words.`phoneTabActivity`())
            }
            "square-inner", "wide-inner" -> {
                showTasksWithCard()
                val name = if (shape == "square-inner") "01-square-inner" else "02-wide-inner"
                photo(name, "card-sample-photo", Words.`phoneSampleCardPhotoTitle`())
            }
            "wide-outer" -> photo("03-wide-outer", "card-sample-photo", Words.`phoneSampleCardPhotoTitle`())
            else -> error("No screenshot set for $shape")
        }
    }

    private fun openActivity(tab: String) {
        front.await()
        shown("record-back").tapWhenStill(compose)
        shown(tab).tapWhenStill(compose)
    }

    private fun showTasksWithCard() {
        key(KeyEvent.KEYCODE_2)
        if (compose.onAllNodesWithTag("phone-sidebar").fetchSemanticsNodes().isEmpty()) {
            shown("toggle-phone-panels").tapWhenStill(compose)
        }
        shown("task-sample-3")
    }

    private fun shown(tag: String) = if (tag == "activity-text") {
        val rows = compose.onAllNodesWithTag(tag, useUnmergedTree = true)
        var visible = -1
        compose.waitUntil(15_000) {
            visible = rows.fetchSemanticsNodes().indices.firstOrNull { rows[it].isDisplayed() } ?: -1
            visible >= 0
        }
        rows[visible]
    } else {
        compose.onNodeWithTag(tag).also { node ->
            compose.waitUntil(15_000) { node.isDisplayed() }
            node.assertIsDisplayed()
        }
    }

    private fun photo(name: String, tag: String, caption: String) {
        shown(tag)
        front.await()
        val body = when (tag) {
            "card-sample-photo" -> Words.`phoneSampleCardPhotoBody`()
            "card-sample-friday" -> Words.`phoneSampleCardFridayBody`()
            "card-sample-swap" -> Words.`phoneSampleCardSwapBody`()
            else -> null
        }
        if (body != null) {
            assertTrue("The sample card body is visible: $name", front.shows(body))
            // Accessibility can see the text before Compose applies the height reported by the WebView.
            CardNodes.waitForDrawn(15_000, compose) { marker ->
                compose.onNode(hasTestTag(tag) and hasAnyAncestor(hasTestTag(marker)), useUnmergedTree = true).isDisplayed()
            }
        }
        CardNodes.awaitSettled(compose)
        front.await()
        val image = screen()
        // Play's PNGs must be opaque; keep the emulator's full raster without scaling or framing it.
        image.setHasAlpha(false)
        val out = File(compose.activity.filesDir, "play-listing").apply { mkdirs() }
        try {
            File(out, "$name.png").outputStream().use { assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            File(out, "$name.txt").writeText("$caption\n")
        } finally {
            image.recycle()
        }
    }

    private fun screen(): Bitmap {
        val display = args.getString("captureDisplay")?.takeUnless { it == "none" }?.let {
            require(it.all(Char::isDigit) && it.isNotEmpty())
            " -d $it"
        }.orEmpty()
        return ParcelFileDescriptor.AutoCloseInputStream(
            instrumentation.uiAutomation.executeShellCommand("screencap -p$display")
        ).use { requireNotNull(BitmapFactory.decodeStream(it)) }
    }

    private fun nextCard() = key(KeyEvent.KEYCODE_RIGHT_BRACKET, KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON)

    private fun key(code: Int, meta: Int = KeyEvent.META_CTRL_ON) {
        front.await()
        val now = SystemClock.uptimeMillis()
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            instrumentation.sendKeySync(KeyEvent(now, SystemClock.uptimeMillis(), action, code, 0, meta))
        }
        CardNodes.awaitSettled(compose)
    }
}
