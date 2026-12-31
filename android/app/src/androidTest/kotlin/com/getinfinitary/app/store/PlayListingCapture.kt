package com.getinfinitary.app.store

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Point
import android.os.ParcelFileDescriptor
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiObject2
import com.getinfinitary.app.R
import com.getinfinitary.app.journeys.CardNodes
import com.getinfinitary.app.journeys.TalkJourney
import com.getinfinitary.app.journeys.tapWhenStill
import com.getinfinitary.kit.HomeControl
import java.io.File
import java.net.URL
import java.util.regex.Pattern
import kotlin.math.abs
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Play listing's screens (docs/android/store-capture.md): the installed app, in the listing's language, joined to a
 * test home that carries the launch video's made-up work in that language (tests/helpers/phoneLaunchWorld.ts). The App
 * Store's own part, `testStorePictures`, takes the same steps on the iPhone.
 *
 * Fixture: a test home of its own for each language and shape, which scripts/android-play-capture.ts starts and seeds.
 * Completion: each picture's screen shows what its picture says, and is kept under the picture's name.
 */
@RunWith(AndroidJUnit4::class)
class PlayListingCapture : TalkJourney() {
    private val front = AppInFront()

    @Test fun capture() = try {
        pictures()
    } catch (failure: Throwable) {
        // The runner closes the activity as the test ends, so only the test can keep the screen it failed on.
        val out = File(instrumentation.targetContext.filesDir, "play-failure").apply { mkdirs() }
        fun keep(name: String, write: (File) -> Unit) = runCatching { write(File(out, name)) }.onFailure(failure::addSuppressed)
        keep("screen.png") { file -> file.outputStream().use { screen().compress(Bitmap.CompressFormat.PNG, 100, it) } }
        keep("nodes.txt") { it.writeText(CardNodes.describe(CardNodes.read(instrumentation))) }
        throw failure
    }

    private fun pictures() {
        val shape = requireNotNull(argument("listingShape"))
        launchFresh()
        front.await()
        assertEquals(argument("catalogLanguage"), instrumentation.targetContext.getString(R.string.catalog_language))
        if (shape == "phone") photo("close")
        // Joined by its link, not the paste sheet, whose Continue a wide display's taskbar can cover.
        openLink(requireNotNull(argument("joinLink")))
        shown(By.res("join-confirm"), "the app's ask to join").tapWhenStill()
        reach()
        front.await()
        when (shape) {
            "phone" -> {
                hero()
                photo("hero")
                pane("tasks")
                shown(By.res("task-launch-landing"), "the launch's tasks")
                photo("crew")
                pane("home")
                deck()
                photo("deck")
                rigor()
                photo("rigor")
                automation()
                photo("automation")
                panels()
                photo("panels")
                pane("home")
                vendor()
                photo("vendor")
            }
            "tablet" -> {
                sidebar()
                hero()
                pane("tasks")
                photo("01-hero")
                deck()
                sidebar()
                photo("02-deck")
                rigor()
                sidebar()
                photo("03-rigor")
                automation()
                sidebar()
                panels()
                photo("04-automation")
            }
            "square-inner" -> {
                deck()
                sidebar()
                pane("tasks")
                photo("01-square-inner")
            }
            "wide-inner" -> {
                sidebar()
                hero()
                pane("tasks")
                photo("02-wide-inner")
            }
            "wide-outer" -> {
                automation()
                photo("03-wide-outer")
            }
            else -> error("No screenshot set for $shape")
        }
    }

    /** The first mate and its crew after the launch's ask. */
    private fun hero() {
        stage("hero")
        shown(By.res("crew-task-launch-landing"), "the crew around the first mate")
    }

    /** The plan card, the first of three. */
    private fun deck() = card("deck")

    /** The returns merge card, read down to its proof and its map. */
    private fun rigor() {
        val said = card("rigor")
        val foot = By.text(said.getString("foot"))
        reveal(foot, "the card's map")
        // The map stands under its line, so the card moves on until the line stands a third
        // of the way down, with the end of the proof above it.
        val above = withLatest("the line over the map", find = { shown(foot, "the line over the map") }) { it.visibleBounds.top }
        cardScroller()?.let { card ->
            val window = card.visibleBounds
            val share = (above - window.top).toFloat() / window.height() - 0.32f
            if (share > 0.05f) card.scroll(Direction.DOWN, share.coerceAtMost(1f))
        }
        CardNodes.awaitSettled()
    }

    /** The Monday sales report an automation brought back. */
    private fun automation() = card("automation")

    /** The running club's panel. */
    private fun panels() {
        pane("panels")
        shown(By.res("panel-header-weekly-runs"), "the running club's panel")
        val words = requireNotNull(argument("panelWords"))
        assertTrue("The panel never drew $words\n${dump()}", front.holds(STAGE_MS) { allWords().any { it.first == words } })
    }

    /** Three computers' crews, and one crewmate's summary naming its computer and its model. */
    private fun vendor() {
        stage("vendor")
        val social = By.res("crew-task-launch-social")
        val scene = shown(By.res("crew-scene"), "the crew scene").visibleBounds
        fun drag(dx: Int) {
            val from = Point(scene.centerX() - dx / 2, scene.top + scene.height() / 12)
            val to = Point(from.x + dx, from.y)
            // Five milliseconds a step, resting at the end so the scene stops where the finger does.
            device.swipe(arrayOf(from, to, to), 60)
            CardNodes.awaitSettled()
        }
        // The scene opens on this computer and is wider than a phone, so the other computer's crew comes into view as a person
        // drags to it; a part off the screen is in no accessibility tree.
        val step = scene.width() * 2 / 5
        for (dx in List(5) { -step } + List(10) { step }) {
            if (front.holds(1_500) { device.hasObject(social) }) break
            drag(dx)
        }
        val shift = scene.centerX() - shown(social, "the Linux computer's crewmate").visibleBounds.centerX()
        // In a right-to-left language the scene draws a crewmate where it does in any other, but accessibility reads its
        // place mirrored, so the drag goes the other way and the press is accessibility's own, which needs no place.
        val mirrored = instrumentation.targetContext.resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
        if (abs(shift) > scene.width() / 6) drag(if (mirrored) -shift else shift)
        assertTrue("The Linux computer's crewmate never took a press\n${dump()}", front.holds(STAGE_MS) {
            var crewmate: AccessibilityNodeInfo? = null
            eachNode { node ->
                if (node.viewIdResourceName == "crew-task-launch-social") crewmate = node
                crewmate == null
            }
            crewmate?.tapWhenStill() == true
        })
        shown(By.res("crew-summary-model"), "the crewmate's summary with its model")
    }

    /** Puts a stage's card on the deck and waits until its body has drawn. */
    private fun card(stage: String): JSONObject {
        val said = stage(stage)
        val title = said.getString("title")
        val body = said.getString("body")
        assertTrue("The card's body is on the page: $body\n${dump()}", front.holds(STAGE_MS) { allWords().any { body in it.first } })
        // A card a little taller than its view can open scrolled past its title.
        reveal(By.res("card-title").text(title), "the card titled $title")
        return said
    }

    private fun stage(name: String): JSONObject {
        // Bringing the other computers in reach starts two more runs of the core, which outlasts a control's usual budget.
        val answer = HomeControl.ask(URL("${control.trimEnd('/')}/launch-stage"), "POST", name, STAGE_MS.toInt())
        assertEquals("The test home refused the stage $name: ${answer.body}", 200, answer.status)
        return JSONObject(answer.body)
    }

    private fun pane(name: String) {
        front.await()
        tab(name)
    }

    /** Opens the wide layout's sidebar beside the stage. A card that arrives may fold it, so it opens after its card. */
    private fun sidebar() {
        front.await()
        if (!exists(By.res("phone-sidebar"))) tap(By.res("toggle-phone-panels"))
        shown(By.res("phone-sidebar"), "the sidebar")
    }

    private fun shown(selector: BySelector, why: String): UiObject2 {
        front.holds(STAGE_MS) { device.hasObject(selector) }
        return requireVisible(selector, why)
    }

    private fun photo(name: String) {
        // The keyboard a typed link raised is down before any picture.
        keyboardDownIfUp()
        statusBar()
        taskbarAway()
        CardNodes.awaitSettled()
        front.await()
        val image = screen()
        // Play's PNGs must be opaque; keep the emulator's full raster without scaling or framing it.
        image.setHasAlpha(false)
        val out = File(instrumentation.targetContext.filesDir, "play-listing").apply { mkdirs() }
        try {
            File(out, "$name.png").outputStream().use { assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        } finally {
            image.recycle()
        }
    }

    /**
     * A fixed time, a full Wi-Fi signal and battery, and no notification. SystemUI forgets them each time it starts, and a
     * hosted emulator can end it in the middle of a capture, so they are set again before every picture.
     */
    private fun statusBar() {
        val clock = By.res("com.android.systemui:id/clock")
        repeat(3) {
            for (command in STATUS_BAR)
                device.executeShellCommand("am broadcast -a com.android.systemui.demo -e command $command")
            // A language may write the time with a leading zero or its own digits.
            val set = front.holds(10_000) {
                runCatching { device.findObject(clock)?.text }.getOrNull().orEmpty()
                    .filter(Char::isDigit).map(Char::digitToInt).joinToString("").trimStart('0') == "941"
            }
            if (set) return
        }
        error("The status bar never showed the pictures' time\n${dump()}")
    }

    /** Android's taskbar comes up over a wide display's app and stays while a test drives it; a touch outside sends it away. */
    private fun taskbarAway() {
        val bar = By.res(Pattern.compile(".*:id/taskbar_view"))
        if (!device.hasObject(bar)) return
        // A wide layout's top row is empty between its buttons, and so is the join screen's top.
        val row = runCatching { device.findObject(By.res("settings-button"))?.visibleBounds?.centerY() }.getOrNull() ?: (device.displayHeight / 12)
        device.tapWhenStill(device.displayWidth / 2, row)
        assertTrue("The taskbar stayed over the app\n${dump()}", front.holds(15_000) { !device.hasObject(bar) })
    }

    private fun screen(): Bitmap {
        val display = argument("captureDisplay")?.takeUnless { it == "none" }?.let {
            require(it.all(Char::isDigit) && it.isNotEmpty())
            " -d $it"
        }.orEmpty()
        return ParcelFileDescriptor.AutoCloseInputStream(
            instrumentation.uiAutomation.executeShellCommand("screencap -p$display")
        ).use { requireNotNull(BitmapFactory.decodeStream(it)) }
    }

    private companion object {
        // Before the class, since a journey's own start already presses Home.
        @BeforeClass @JvmStatic fun clearTheWay() = AppInFront().clearTheWay()

        /** How long a stage, or a picture's screen, may take on a hosted emulator. */
        const val STAGE_MS = 90_000L

        val STATUS_BAR = listOf(
            "enter",
            "clock -e hhmm 0941",
            "battery -e level 100 -e plugged false -e powersave false",
            "network -e mobile hide",
            "network -e wifi show -e level 4 -e fully true",
            "notifications -e visible false",
        )
    }
}
