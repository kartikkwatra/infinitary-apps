package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneTask
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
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
 * INF-17262: the crew summary held each row of its plan's short labels to 15 dp, so at 200% text they sat on the line
 * over the footer. At every text size Android's own setting offers, the labels keep the room over that line they have at
 * the default size, and past eight dots, where they stagger, the row above stays clear of the dots.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CrewSummaryPlanDotsTest(textScale: Float) : PhoneScreenFixture() {
    // Set as the test is made, before the Compose rule opens its window.
    init {
        RuntimeEnvironment.setFontScale(textScale)
    }

    private val recorded by lazy { StandInComputer.recorded("PhoneTaskFacts.generated.json")["cases"].list }

    @Test fun theLabelsStayClearOfTheLineBelowThem() {
        summary("waiting for its checks")
        assertEquals("the plan's labels", 4, labels().size)
        assertRoom("under the labels", ROOM_OVER_THE_LINE, lineTop() - labels().maxOf(::bottom))
    }

    @Test fun staggeredLabelsStayClearOfTheDotsAndTheLine() {
        summary("a long plan, clipped")
        val (above, below) = labels().sortedBy(::top).chunked(6)
        assertEquals("the plan's labels", 12, labels().size)
        assertRoom("between the rows for the dots", DOTS, below.minOf(::top) - above.maxOf(::bottom))
        assertRoom("under the labels", ROOM_OVER_THE_LINE, lineTop() - below.maxOf(::bottom))
    }

    /** The summary of a recorded task, once the record's own read of it has answered. */
    private fun summary(name: String) {
        val task = JsonObject(recorded.single { it["name"].text == name }["row"]!!.jsonObject + ("waitingCardId" to JsonNull))
        val computer = StandInComputer(mapOf(PhoneRequest.`detail`.raw to task))
        val session = PhoneSession(mac, { computer }, scope, "1.0.0", decoding = Dispatchers.Main)
        val shown = PhoneTask.read(task)
        compose.setContent { PhoneLook(dark = false) { CrewSummary(session, shown, listOf(shown), show = {}, open = {}) } }
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload")
        until { computer.answer(); session.reach.value == PhoneReach.InReach }
        until { computer.answer(); showing("crew-summary-plan-dots") && showing("crew-summary-line") }
        repeat(5) { computer.answer(); compose.waitForIdle() }
    }

    // The unmerged tree keeps the labels, whose semantics the dots clear, and the dots' canvas, which has no words.
    private fun labels() = compose.onAllNodes(
        hasAnyAncestor(hasTestTag("crew-summary-plan-dots")) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Text), useUnmergedTree = true,
    ).fetchSemanticsNodes()

    private fun lineTop() = compose.onNodeWithTag("crew-summary-line", useUnmergedTree = true).fetchSemanticsNode().positionInRoot.y

    private fun top(node: SemanticsNode) = node.positionInRoot.y

    private fun bottom(node: SemanticsNode) = node.positionInRoot.y + node.size.height

    /** At least `dp`, short of it by no more than the half pixel each edge is rounded to. */
    private fun assertRoom(where: String, dp: Int, pixels: Float) {
        val least = dp * context.resources.displayMetrics.density - 1
        assertTrue("The room $where is $pixels px, under $least px", pixels >= least)
    }

    companion object {
        private const val ROOM_OVER_THE_LINE = 10
        private const val DOTS = 12

        // Android 15's Settings, Display, Font size (`entryvalues_font_size`).
        @JvmStatic
        @Parameters(name = "{0}")
        fun scales(): List<Array<Any>> = listOf(0.85f, 1f, 1.15f, 1.3f, 1.5f, 1.8f, 2f).map { arrayOf(it) }
    }
}
