package com.getinfinitary.app

import android.content.pm.PackageManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import com.getinfinitary.kit.PhoneLimits
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.After
import androidx.compose.ui.test.performSemanticsAction
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.TimeZone

/**
 * INF-10381's part 3 (the captain: "level with the iPhone's ... pictured before and after in light, dark, Arabic and 200%
 * text"): the merge card's head, its steps only the person can take and the crew's steps after the merge, its risk sheet,
 * browser strip, reply limit, photo menu, pager menu and its back's thread, read from a stand-in computer through the real
 * session, in each of the four looks at a mid-range phone's size. The words are asserted in English, the light look; the
 * other looks assert the parts are there and keep their pictures. Robolectric has no System WebView, so the card's body
 * is not drawn here.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = android.app.Application::class, sdk = [35])
class CardPartsPicturesTest(private val look: Look) : PhoneScreenFixture() {
    enum class Look(val label: String, val qualifiers: String, val dark: Boolean = false, val fontScale: Float = 1f) {
        Light("light", "w411dp-h891dp-xhdpi"),
        Dark("dark", "w411dp-h891dp-night-xhdpi", dark = true),
        Arabic("arabic", "ar-w411dp-h891dp-xhdpi"),
        MiddleText("font-130", "w411dp-h891dp-xhdpi", fontScale = 1.3f),
        LargeText("font-200", "w411dp-h891dp-xhdpi", fontScale = 2f),
    }

    private val zone = TimeZone.getDefault()
    private val pictures = File("build/outputs/roborazzi")
    private val english = look == Look.Light

    @Before fun look() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        RuntimeEnvironment.setQualifiers(look.qualifiers)
        RuntimeEnvironment.setFontScale(look.fontScale)
        // A phone with a camera, where Add photos offers Take photo beside Choose photos.
        shadowOf(context.packageManager).setSystemFeature(PackageManager.FEATURE_CAMERA_ANY, true)
        words()
    }

    @After fun back() { TimeZone.setDefault(zone) }

    private fun shot(name: String) = compose.onRoot().captureRoboImage(File(pictures, "card-parts-$name-${look.label}.png").path)

    private val ofCard = hasAnyAncestor(hasTestTag("card-${MergeCardFixture.CARD_ID}"))

    /** A part of the merge card, never of its neighbours in the row. */
    private fun inCard(tag: String) = compose.onNode(hasTestTag(tag) and ofCard)

    private fun shows(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    private fun cardShows(tag: String) = compose.onAllNodes(hasTestTag(tag) and ofCard).fetchSemanticsNodes().isNotEmpty()

    /** Every word a part draws, in order: the merge card's face's own, or, with `face` false, any shown part's, such as its back's. */
    private fun wordsOf(tag: String, face: Boolean = true): String {
        val part = hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag))
        return compose.onAllNodes(if (face) part and ofCard else part, useUnmergedTree = true).fetchSemanticsNodes()
            .flatMap { node -> node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } }.joinToString("\n")
    }

    private fun top(tag: String): Float = inCard(tag).fetchSemanticsNode().boundsInRoot.top

    @Test fun mergeCardParts() {
        val computer = MergeCardFixture.computer()
        val session = inReach(computer, dark = look.dark, cards = MergeCardFixture.cards)
        // The shown card reads its thread and its task's record once it is in reach.
        until { computer.answer(MergeCardFixture.cards); cardShows("card-title") && cardShows("thread-cue") && cardShows("card-browser-strip") }
        // The strip reads the record again when the board arrives, which can be as the wait above ends, so this one answers too.
        until { computer.answer(MergeCardFixture.cards); wordsOf("card-browser-line").contains("charts.example.org") }
        // In every look the site and who drives it read whole, the button beside them or under them.
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        inCard("card-browser-line").performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertTrue("the browser line is cut in ${look.label}", !layouts.single().hasVisualOverflow)
        assertTrue(cardShows("card-risk"))
        assertTrue(cardShows("card-revised"))
        assertTrue(cardShows("card-asked"))
        if (english) {
            assertTrue(wordsOf("card-revised"), wordsOf("card-revised").startsWith("Revised ") && wordsOf("card-revised").endsWith("\u20031 part new"))
            assertTrue(wordsOf("card-asked-label"), wordsOf("card-asked-label").startsWith("You asked\u2003"))
            assertEquals("Keep the north entrance clear on the next chart, at every tide.", wordsOf("card-asked-toggle"))
            // A browser held by nobody between its crewmate's turns, as its task's record says.
            assertEquals("charts.example.org\u2003nobody is driving", wordsOf("card-browser-line"))
        }
        shot("face")

        // A merge card draws the steps under its body, the person's own first, then the crew's.
        inCard("card-after-merge").performScrollTo()
        compose.waitForIdle()
        assertTrue(top("card-required-actions") < top("card-after-merge"))
        if (english) {
            assertEquals(
                "After merging, you need to…\nPost the new chart at the harbour office\u2003Harbour office\n" +
                    "Skippers keep reading the old chart until it is posted.\nWhy only you: The crew cannot reach the noticeboard inside the harbour office.",
                wordsOf("card-required-actions"),
            )
            assertEquals(
                "After merging, the crew starts\nContinue: Send the new chart to the pilot boats\n" +
                    "Every pilot boat carries the chart with the north entrance kept clear.\nA crewmate does this in a working copy",
                wordsOf("card-after-merge"),
            )
        }
        shot("steps")

        inCard("card-action-merge").performScrollTo()
        compose.waitForIdle()
        shot("end")

        inCard("card-reply").performScrollTo().performTextReplacement("a".repeat(PhoneLimits.reply + 1))
        compose.waitForIdle()
        if (english) inCard("reply-line").assertTextEquals("Keep your reply within 4,000 characters.")
        else assertTrue(cardShows("reply-line"))
        inCard("card-send").assertIsNotEnabled()
        // The line sits under the field, which a reply this long has grown past the card's foot.
        inCard("reply-line").performScrollTo()
        compose.waitForIdle()
        shot("reply-too-long")
        inCard("card-reply").performTextReplacement("")
        compose.waitForIdle()
        assertTrue(!cardShows("reply-line"))

        inCard("reply-photos").performClick()
        until { shows("take-photo") && shows("choose-photos") }
        if (english) {
            compose.onNodeWithTag("choose-photos").assertTextEquals("Choose photos")
            compose.onNodeWithTag("take-photo").assertTextEquals("Take photo")
        }
        shot("photo-menu")
        // Choose photos opens the system Photo Picker, as Add photos did alone before.
        compose.onNodeWithTag("choose-photos").performClick()
        until { !shows("take-photo") }
        assertEquals(android.provider.MediaStore.ACTION_PICK_IMAGES, shadowOf(context).nextStartedActivityForResult?.intent?.action)

        inCard("card-risk").performScrollTo().performClick()
        until { shows("risk-sheet") }
        if (english) {
            assertEquals("Dependencies\u2003adds a package\nAdds the tide table reader", wordsOf("risk-deps", face = false))
        }
        shot("risk-sheet")
        compose.onNodeWithTag("viewer-done").performClick()
        until { !shows("risk-sheet") }

        compose.onNodeWithTag("card-pager-count").performClick()
        until { shows("card-pager-pick-${MergeCardFixture.CARD_ID}") }
        shot("pager-menu")
        // A pick shows that card, and the count follows; the merge card's own pick brings it back.
        val second = MergeCardFixture.secondCardId
        compose.onNodeWithTag("card-pager-pick-$second").performClick()
        until { !shows("card-pager-pick-$second") && wordsOf("card-pager-count", face = false).startsWith(if (english) "2 of 3" else "") }
        if (english) assertEquals("2 of 3", wordsOf("card-pager-count", face = false))
        compose.onNodeWithTag("card-pager-count").performClick()
        until { shows("card-pager-pick-${MergeCardFixture.CARD_ID}") }
        compose.onNodeWithTag("card-pager-pick-${MergeCardFixture.CARD_ID}").performClick()
        until { !shows("card-pager-pick-${MergeCardFixture.CARD_ID}") }
        if (english) until { wordsOf("card-pager-count", face = false) == "1 of 3" }

        inCard("thread-cue").performScrollTo().performClick()
        until { computer.answer(MergeCardFixture.cards); shows("card-back") && !cardShows("card-title") }
        if (english) {
            assertEquals("Written by ${MergeCardFixture.SURVEY_LABEL}", wordsOf("thread-contributor", face = false))
            assertEquals("Settings\u20031 value\n▸", wordsOf("thread-settings", face = false))
        }
        shot("back")
        compose.onNodeWithTag("thread-settings-toggle").performScrollTo().performClick()
        until { shows("thread-settings-rows") }
        if (english) assertEquals("tides  The evening tide", wordsOf("thread-settings-rows", face = false))
        shot("back-settings")

        // The browser's button opens the page's own screen. This computer sends its pages to no phone, so the screen says
        // what to update in the page's place. Pressed last, since it covers the card.
        compose.onNodeWithTag("thread-return").performClick()
        until { cardShows("card-browser") }
        inCard("card-browser").performScrollTo().performClick()
        until { shows("browser-update") }
        if (english) assertEquals("Update Infinitary on Studio to show this task's browser here.", wordsOf("browser-update", face = false))
        compose.onNodeWithTag("browser-screen").captureRoboImage(File(pictures, "card-parts-browser-update-${look.label}.png").path)
    }

    companion object {
        @JvmStatic
        @Parameters(name = "{0}")
        fun looks(): List<Array<Any>> = Look.entries.map { arrayOf(it) }
    }
}
