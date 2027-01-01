package com.getinfinitary.app

import android.app.Application
import androidx.compose.material3.LocalTextStyle
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.text.rememberTextMeasurer
import com.getinfinitary.kit.PhoneTaskTime
import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * INF-20150: a lane's total sat in a 64 dp column on one line, so a total of an hour or more lost its end in the longer
 * languages, French's `1 h 0 min` among them. In every language the catalog has, on the narrowest phone and at the
 * largest text that keeps the totals beside their tracks, each total's box holds its words on one line, and every
 * total starts at one edge, so the tracks still end together.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w360dp-h800dp-xxhdpi")
class TaskTimelineTotalsTest(language: String) : PhoneScreenFixture() {
    init {
        RuntimeEnvironment.setQualifiers("+" + if ('-' in language) "b+${language.replace('-', '+')}" else language)
    }

    @Test fun everyTotalStandsWhole() = assertWhole()

    @Test @Config(fontScale = 1.3f) fun everyTotalStandsWholeAtTheLargestTextBesideTheTracks() = assertWhole()

    private fun assertWhole() {
        var words = emptyList<Int>()
        compose.setContent {
            PhoneLook(dark = false) {
                val measurer = rememberTextMeasurer()
                val style = LocalTextStyle.current.merge(PhoneFonts.mono)
                words = TIME.lanes.map { measurer.measure(PhoneTaskTime.length(it.totalMs), style, maxLines = 1, softWrap = false).size.width }
                TimelineContent(TIME)
            }
        }
        compose.waitForIdle()
        val totals = compose.onAllNodesWithTag("task-time-total", useUnmergedTree = true).fetchSemanticsNodes()
        assertEquals(TIME.lanes.size, totals.size)
        for ((index, total) in totals.withIndex()) {
            val said = PhoneTaskTime.length(TIME.lanes[index].totalMs)
            assertTrue("\"$said\" is ${words[index]} px wide on one line, its box ${total.size.width} px", total.size.width >= words[index])
        }
        assertEquals("every total starts at one edge", 1, totals.map { it.positionInRoot.x }.toSet().size)
    }

    companion object {
        private const val MINUTE = 60_000.0
        private const val HOUR = 60 * MINUTE

        /** A task ten days long whose lanes take the lengths a total can say: under a minute, minutes, hours and days. */
        private val TIME = PhoneTaskTime.read(
            Json.parseToJsonElement(
                """{"from": 0, "to": ${240 * HOUR}, "open": false, "lanes": [
                    {"lane": "working", "spans": [{"from": 0, "to": ${23 * HOUR + 59 * MINUTE}}], "totalMs": ${23 * HOUR + 59 * MINUTE}},
                    {"lane": "checks", "spans": [], "totalMs": ${59 * MINUTE}},
                    {"lane": "review", "spans": [], "totalMs": 30000},
                    {"lane": "waiting-in-line", "spans": [], "totalMs": ${239 * HOUR}},
                    {"lane": "merging", "spans": [], "totalMs": $HOUR}]}""",
            ),
        )!!

        @JvmStatic
        @Parameters(name = "{0}")
        fun cases(): List<Array<Any>> = File(System.getProperty("infinitary.catalog") ?: error("The build names the catalog folder"))
            .list()!!.sorted().map { arrayOf(it) }
    }
}
