package com.getinfinitary.app.journeys

import android.graphics.Point
import android.graphics.Rect
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inspector.WindowInspector
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.regex.Pattern
import kotlin.math.abs

/**
 * The `browser` part (scripts/android-test-plan.ts), what the iPhone's `testSignInFromTheTasksBrowser` checks (outside
 * request #1382, part phone-browser): a person with only their phone signs in to a site in a task's browser and gives it
 * back.
 *
 * Data: a scripted crewmate's request on a local site that asks for an email, a password and a code, in the Google Chrome
 * installed on the computer that runs the part (tests/helpers/phoneBrowser.ts); the emulator's screen lock PIN stands in
 * for a person's. Completion: with no screen lock, or a question backed out of, nothing that takes the page reaches the
 * computer; the page is laid out for the phone while the person holds it and at 1280 by 800 otherwise; the site was given
 * the right words, those still being composed too; a page taken on another screen is only watched until the person
 * confirms once; a page's dialog and a site's ask take either answer; a pinch enlarges the picture alone and Fit fits it
 * again; the recent apps show none of the page, pictures stop while the app is away and control stays; no typed word and
 * no picture of the page is in the app's stored files; the crewmate is woken once by Return control;
 * an older computer says to update.
 */
@RunWith(AndroidJUnit4::class)
class BrowserJourney : SecretsJourney() {
    @Test fun signInFromTheTasksBrowser() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val request = home("browser-request")
        val title = request.getString("title")
        val back = request.getString("back")
        showDrawnCard(title)
        onCard(title, SIGN_IN)
        waitUntilEnabled(By.res(SIGN_IN), "Open browser and sign in")
        picture("browser-request")

        // No screen lock: the phone refuses before anything is asked of the computer.
        reveal(SIGN_IN).tapWhenStill()
        seeText("Set a passcode on this phone or tablet before you take control of a task's browser.")
        val refused = browserState()
        assertEquals("$refused", 0, takes(refused))
        assertFalse("$refused", refused.getBoolean("held"))

        setScreenLock()
        waitUntilEnabled(By.res(SIGN_IN), "Open browser and sign in")
        reveal(SIGN_IN).tapWhenStill()
        answerScreenLock()
        // The page is watched at once; it is the person's once the computer has it in the profile that keeps their sign-in.
        requireVisible(By.res("browser-return"), "Return control", 40_000)
        requireVisible(PAGE, "the task's page")
        requireVisible(By.res("browser-hidden"), "that the crewmate cannot see the page")

        // Held, the page has this phone's room, so a place on the page is that place on the picture.
        // Its sign-in may still be loading at that size, with no field drawn.
        var laidOut = page("laid out for this phone") { fits(it) && box("email", it) != null }
        drawn(PAGE)
        fillsThePage()
        picture("browser-held")
        night(true)
        requireVisible(PAGE, "the page under the dark look")
        drawn(PAGE)
        fillsThePage()
        picture("browser-held-dark")
        night(false)
        requireVisible(PAGE, "the page back under the light look")
        requireVisible(By.res("browser-return"), "Return control after a new look")
        laidOut = page("laid out for this phone after a new look") { fits(it) && box("email", it) != null }

        // The email comes from a keyboard's keys, the password as the on-screen keyboard commits a word.
        tapOnPage("email", laidOut)
        eventually("The keyboard never came for the email") { imeUp() }
        drawn(PAGE)
        picture("browser-keyboard")
        // Words still being composed, as Japanese, Chinese and Korean keyboards leave them, go to the field they were
        // typed for before a tap on the page or a hidden keyboard.
        val email = request.getString("email")
        type(email.dropLast(COMPOSED))
        typed(email.dropLast(COMPOSED))
        compose(email.takeLast(COMPOSED))
        tapOnPage("email", laidOut)
        typed(email)
        tap(By.res("browser-keyboard"))
        eventually("The keyboard stayed") { !imeUp() }
        tapOnPage("password", laidOut)
        eventually("The keyboard never came for the password") { imeUp() }
        val password = request.getString("password")
        commit(password.dropLast(COMPOSED))
        typed(password.dropLast(COMPOSED))
        compose(password.takeLast(COMPOSED))
        tap(By.res("browser-keyboard"))
        eventually("The keyboard stayed") { !imeUp() }
        typed(password)
        tap(By.res("browser-keyboard"))
        eventually("The keyboard never came back for the password") { imeUp() }
        // The app waits before it takes a keyboard that left for hidden by the person, and a tap on the field asks at once.
        device.pressBack()
        eventually("Back left the keyboard up") { !imeUp() }
        tapOnPage("password", laidOut)
        eventually("The keyboard never came for a field tapped right after Back") { imeUp() }
        device.executeShellCommand("input keyevent 66")
        val asksCode = page("the code's page") { it.optString("path") == "/code" && box("code", it) != null }
        tapOnPage("code", asksCode)
        eventually("The keyboard never came for the code") { imeUp() }
        type(request.getString("code"))
        typed(request.getString("code"))
        drawn(PAGE)
        picture("browser-code")
        device.executeShellCommand("input keyevent 66")
        page("the account's page") { it.optString("path") == "/account" }
        val heard = browserState().getJSONObject("signedIn")
        for (word in listOf("email", "password", "code")) assertTrue("The site was given the right $word: $heard", heard.getBoolean(word))
        assertEquals("One sign-in reached the site", 1, heard.getInt("tries"))
        eventually("No field, and the keyboard stayed") { !imeUp() }

        // One finger scrolls the page itself.
        drawn(PAGE)
        val shown = bounds()
        // UiDevice's own drag rests on the page first, which is a long press.
        device.swipe(shown.centerX(), shown.top + shown.height() * 3 / 4, shown.centerX(), shown.top + shown.height() / 4, 30)
        page("scrolled") { it.optDouble("scrolled", 0.0) > 100 }
        drawn(PAGE)
        picture("browser-signed-in")

        // Every other screen a held page has, in each look.
        for ((look, berths) in listOf("" to 3, "-dark" to 4)) {
            night(look.isNotEmpty())
            requireVisible(PAGE, "the page in this look", 20_000)
            requireVisible(By.res("browser-return"), "Return control in this look")

            // A typed address: by the site's name on a phone, by Ctrl L with a tablet's keyboard.
            if (tablet()) device.pressKeyCode(KeyEvent.KEYCODE_L, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON) else tap(By.res("browser-site"))
            val address = requireVisible(By.res("browser-address"), "the address field")
            eventually("The keyboard never came for the address") { imeUp() }
            drawn(PAGE)
            picture("browser-address$look")
            // The address starts selected, so a whole one typed over it stands alone.
            val typed = address.text.orEmpty().substringBefore("?") + "?berths=$berths"
            type(typed)
            eventually("The address never read what was typed over it") { device.findObject(By.res("browser-address"))?.text == typed }
            device.executeShellCommand("input keyevent 66")
            page("the typed address") { it.optString("search") == "?berths=$berths" && box("book", it) != null }
            eventually("The keyboard stayed after the address") { !imeUp() }

            // The request's own steps and its reply, behind the line under the page.
            tap(By.res("browser-card"))
            requireVisible(By.res("browser-card-reply"), "the request's reply")
            seeText(STEPS, 20_000)
            CardNodes.awaitSettled()
            eventually("The request's steps are in the sheet and never drawn") { written(STEPS) }
            picture("browser-card-sheet$look")
            tap(By.res("browser-card-close"))
            if (!waitForGone(By.res("browser-card-reply"))) fail("The request's sheet stayed\n${dump()}")

            // A page's dialog and a site's ask, each answered both ways between the two looks.
            press("book")
            requireVisible(By.res("browser-dialog"), "the page's dialog", 20_000)
            seeText("Book berth 3 for June?")
            CardNodes.awaitSettled()
            picture("browser-dialog$look")
            tap(By.res(if (look.isEmpty()) "browser-dialog-cancel" else "browser-dialog-ok"))
            page("the dialog's answer") { it.optString("said") == if (look.isEmpty()) "not booked" else "booked" }
            press("alerts")
            requireVisible(By.res("browser-question"), "the site's ask", 20_000)
            CardNodes.awaitSettled()
            fillsThePage(scrolls = true)
            picture("browser-ask$look")
            tap(By.res(if (look.isEmpty()) "browser-not-now" else "browser-allow"))
            page("the ask's answer") { it.optString("said") == if (look.isEmpty()) "alerts denied" else "alerts granted" }
            if (!waitForGone(By.res("browser-question"))) fail("The ask stayed\n${dump()}")
        }
        night(false)
        requireVisible(PAGE, "the page back under the light look", 20_000)
        requireVisible(By.res("browser-return"), "Return control after the looks")
        drawn(PAGE)

        // A pinch enlarges the picture alone: the page is asked for no other size, and Fit, there only while the picture is
        // enlarged, fits it again. The site's words stand in a column at the left of a tablet, so that is where it is pinched:
        // the middle there is bare, and enlarged it leaves one color on the glass.
        val fitted = ofTheSite(bounds())
        requireVisible(PAGE, "the page to pinch").apply {
            val view = visibleBounds
            if (tablet()) setGestureMargins(view.width() / 10, view.height() / 10, view.width() * 7 / 10, view.height() / 10)
        }.pinchOpen(0.75f)
        drawn(PAGE)
        page("the same size under a pinch") { fits(it) }
        picture("browser-zoomed")
        tap(By.res("browser-menu"))
        tap(By.text("Fit"))
        eventually("Fit never drew the page's buttons as large as before: $fitted") { abs(ofTheSite(bounds()) - fitted) <= fitted / 50 }
        drawn(PAGE)

        // The recent apps' picture holds no page; nothing is sent to an app that is away, and control stays.
        leaveAndReturn("browser-app-switcher", PAGE) { assertTrue("$it", it.getBoolean("held")) }
        keepsNothing(listOf(email, password))

        // Return control asks what later tasks may do with the sign-in, then the request's card goes and one wake comes.
        tap(By.res("browser-return"))
        requireVisible(By.res("browser-rule"), "what later tasks may do with the sign-in")
        CardNodes.awaitSettled()
        picture("browser-return")
        tap(By.res("browser-rule-ask"))
        tap(By.res("browser-return-confirm"))
        if (!waitForGone(PAGE, 20_000)) fail("The page stayed after Return control\n${dump()}")
        val returned = browserState(30_000) { it.getInt("wakes") == 1 }
        assertEquals("$returned", 1, returned.getInt("wakes"))
        assertFalse("$returned", returned.getBoolean("held"))
        assertFalse("The request's card goes with Return control: $returned", returned.getBoolean("request"))

        // The crewmate's own card shows its page: watched at the size the crewmate works at.
        showDrawnCard(back)
        onCard(back, "card-browser")
        picture("browser-card-button")
        reveal("card-browser").tapWhenStill()
        requireVisible(By.res("browser-take"), "Take control", 20_000)
        page("the crewmate's own size") { it.optInt("width") == 1280 && it.optInt("height") == 800 }
        drawn(PAGE)
        picture("browser-watching")

        // Each take asks again: a question backed out of takes nothing.
        val before = takes(browserState())
        tap(By.res("browser-take"))
        cancelScreenLock()
        seeText("Not confirmed. The browser stays as it was.")
        val kept = browserState()
        assertEquals("$kept", before, takes(kept))
        assertFalse("$kept", kept.getBoolean("held"))

        // Taken on another screen, the page is watched until the person confirms here, once.
        home("browser-taken-elsewhere")
        requireVisible(By.res("browser-elsewhere"), "that this phone has not taken the page", 20_000)
        assertFalse("Return control before a confirmation here", device.hasObject(By.res("browser-return")))
        drawn(PAGE)
        picture("browser-held-elsewhere")
        night(true)
        requireVisible(By.res("browser-elsewhere"), "the same words in the dark look", 20_000)
        drawn(PAGE)
        picture("browser-held-elsewhere-dark")
        night(false)
        requireVisible(By.res("browser-elsewhere"), "the same words back in the light look", 20_000)
        val watched = browserState()
        assertTrue("$watched", watched.getBoolean("held"))
        assertEquals("$watched", 1280, watched.getJSONObject("page").getInt("width"))
        tap(By.res("browser-take"))
        answerScreenLock()
        requireVisible(By.res("browser-return"), "Return control after a confirmation here", 20_000)
        page("laid out for this phone after a confirmation here") { fits(it) }
        tap(By.res("browser-close"))
        if (!waitForGone(PAGE, 10_000)) fail("The page stayed after Close\n${dump()}")
        reveal("card-browser").tapWhenStill()
        requireVisible(By.res("browser-return"), "Return control with no second question", 20_000)

        // Stopped, it says so and offers to open again.
        tap(By.res("browser-menu"))
        tap(By.text("Stop browser"))
        requireVisible(By.res("browser-open-again"), "Open again", 20_000)
        CardNodes.awaitSettled()
        picture("browser-stopped")
        night(true)
        requireVisible(By.res("browser-open-again"), "Open again in the dark look", 20_000)
        picture("browser-stopped-dark")
        night(false)
        requireVisible(By.res("browser-open-again"), "Open again back in the light look", 20_000)
        tap(By.res("browser-open-again"))
        requireVisible(PAGE, "the page opened again", 30_000)
        tap(By.res("browser-close"))
        if (!waitForGone(PAGE, 10_000)) fail("The page stayed after Close\n${dump()}")

        // The task's record has the page too, from its Browser tab.
        onCard(back, "card-task-key").tapWhenStill()
        recordTab("record-tab-browser", Direction.RIGHT)
        requireVisible(TAB, "the page on the record's Browser tab", 20_000)
        drawn(TAB)
        picture("browser-record-tab")
        leaveAndReturn("browser-app-switcher-record", TAB)
        drawn(TAB)
        night(true)
        requireVisible(TAB, "the record's Browser tab in the dark look", 20_000)
        drawn(TAB)
        picture("browser-record-tab-dark")
        night(false)

        // A computer without this change says what to update, in the page's place.
        home("browser-older-home")
        seeText("Update Infinitary on Test Mac mini to show this task's browser here.", 40_000)
        picture("browser-older-computer")
    }

    private fun browserState(): JSONObject = home("browser-state", method = "GET")

    /** The browser's state once `until` holds, or its last answer. */
    private fun browserState(timeout: Long = 20_000, until: (JSONObject) -> Boolean): JSONObject {
        var last = JSONObject()
        CardNodes.waitUntil(timeout, POLL_MS) { last = browserState(); until(last) }
        return last
    }

    private fun page(what: String, until: (JSONObject) -> Boolean): JSONObject {
        val state = browserState { it.optJSONObject("page")?.let(until) == true }
        val page = state.optJSONObject("page")
        if (page == null || !until(page)) fail("The page never read as $what: $state\n${dump()}")
        return page!!
    }

    /**
     * The page's picture is on the glass and has stopped changing. A page at rest is drawn once more, sharp, a quarter
     * second after its last change (docs/task-browser.md, "From a phone"), so a picture counts once it held for longer.
     * A focused field's caret never stops blinking, and stands on two of the 529 places read at most.
     */
    private fun drawn(selector: BySelector) {
        CardNodes.awaitSettled()
        var last = emptyList<Int>()
        var since = 0L
        var moved = 0
        val rested = CardNodes.waitUntil(15_000, POLL_MS) {
            val place = placeOf(selector)
            val shot = CardNodes.screen(instrumentation)
            val now = if (place == null || shot == null) emptyList() else (1..23).flatMap { across ->
                (1..23).map { down -> shot.getPixel(place.left + place.width() * across / 24, place.top + place.height() * down / 24) }
            }
            val changed = if (now.size == last.size) now.indices.count { now[it] != last[it] } else now.size
            if (changed > 2) { last = now; since = SystemClock.uptimeMillis(); moved = changed }
            now.toSet().size > 1 && SystemClock.uptimeMillis() - since >= 1_500
        }
        assertTrue("The page's picture never came to rest: ${last.toSet().size} colours, $moved places in its last change\n${dump()}", rested)
    }

    /**
     * The drawn picture has the page's own room: the site's background reaches all four of the glass's edges, where a
     * picture of another shape leaves bands of the app's. A page that [scrolls] has its bar on the right and its words
     * above and below, so only its left edge is read: a picture that keeps its old shape in less room has bands there.
     */
    private fun fillsThePage(scrolls: Boolean = false) {
        var edges = emptyList<Int>()
        val fills = CardNodes.waitUntil(15_000, POLL_MS) {
            val place = placeOf(PAGE)
            val shot = CardNodes.screen(instrumentation)
            edges = if (place == null || shot == null) emptyList() else if (scrolls) listOf(shot.getPixel(place.left + 3, place.centerY())) else listOf(
                shot.getPixel(place.left + 3, place.centerY()), shot.getPixel(place.right - 4, place.centerY()),
                shot.getPixel(place.centerX(), place.top + 3), shot.getPixel(place.centerX(), place.bottom - 4),
            )
            edges.isNotEmpty() && edges.all { near(it, SITE_BACKGROUND) }
        }
        assertTrue("The drawn page leaves part of its room empty: ${edges.map(Integer::toHexString)}", fills)
    }

    /** Each channel within what the picture's own compression moves a flat color by. */
    private fun near(color: Int, wanted: Int): Boolean = listOf(16, 8, 0).all { abs((color shr it and 0xff) - (wanted shr it and 0xff)) <= 6 }

    /**
     * The glass shows `words`, not only the accessibility tree: a card's body is a web page, which reports its words
     * before it paints them.
     */
    private fun written(words: String): Boolean {
        val place = placeOf(By.text(words)) ?: return false
        val shot = CardNodes.screen(instrumentation) ?: return false
        if (!place.intersect(0, 0, shot.width, shot.height)) return false
        val pixels = IntArray(place.width() * place.height())
        shot.getPixels(pixels, 0, place.width(), place.left, place.top, place.width(), place.height())
        return pixels.count { !near(it, pixels[0]) } > pixels.size / 50
    }

    /** How many pixels of `place` wear the site's button color, which nothing of the app's does. */
    private fun ofTheSite(place: Rect): Int {
        val shot = CardNodes.screen(instrumentation) ?: throw AssertionError("The screen gave no picture")
        val area = Rect(place).apply { check(intersect(0, 0, shot.width, shot.height)) { "$place is off the screen" } }
        val pixels = IntArray(area.width() * area.height())
        shot.getPixels(pixels, 0, area.width(), area.left, area.top, area.width(), area.height())
        return pixels.count { near(it, SITE_BUTTON) }
    }

    /**
     * Leaves the app for the recent apps while `shown` draws the page, and comes back: the app's own card there holds
     * none of the page, no picture is sent meanwhile, and one watch goes on after.
     */
    private fun leaveAndReturn(name: String, shown: BySelector, away: (JSONObject) -> Unit = {}) {
        val before = ofTheSite(placeOf(shown) ?: throw AssertionError("No page to leave\n${dump()}"))
        assertTrue("The page's own buttons show before the app is left: $before pixels", before > 200)
        device.pressHome()
        waitForStop()
        val state = browserState { it.getInt("photographed") == 0 }
        assertEquals("$state", 0, state.getInt("photographed"))
        away(state)
        device.pressRecentApps()
        val middle = Point(device.displayWidth / 2, device.displayHeight / 2)
        eventually("The recent apps never showed the app's own card") {
            device.findObjects(By.res(Pattern.compile(".*:id/snapshot"))).any { it.visibleBounds.contains(middle.x, middle.y) }
        }
        CardNodes.awaitSettled()
        picture(name)
        // The whole screen, as the cards beside the app's own answer to the same name.
        assertEquals("The recent apps show the page", 0, ofTheSite(Rect(0, 0, device.displayWidth, device.displayHeight)))
        device.pressHome()
        bringBack()
        requireVisible(shown, "the page once the app is back", 30_000)
        val watched = browserState { it.getInt("photographed") == 1 }
        assertEquals("$watched", 1, watched.getInt("photographed"))
    }

    /** None of the app's stored files holds a typed word or a JPEG, the form the page's pictures come in. */
    private fun keepsNothing(words: List<String>) {
        val app = instrumentation.targetContext
        val files = listOfNotNull(app.dataDir, app.externalCacheDir, app.getExternalFilesDir(null)).flatMap { it.walkTopDown().filter(File::isFile) }
        assertTrue("The app's stored files were read", files.isNotEmpty())
        // One byte a character, so a file's bytes and what is looked for compare as they stand.
        val kept = words.flatMap { listOf(it.toByteArray(), it.toByteArray(Charsets.UTF_16LE)) }.map { String(it, Charsets.ISO_8859_1) } +
            "\u00ff\u00d8\u00ff\u00e0\u0000\u0010JFIF"
        val holding = files.filter { file ->
            val bytes = runCatching { file.readText(Charsets.ISO_8859_1) }.getOrDefault("")
            kept.any { it in bytes }
        }
        assertEquals("Files keep a typed word or a picture of the page", emptyList<String>(), holding.map { it.name })
    }

    /** The asks that take a page: a card's press and Take control. */
    private fun takes(state: JSONObject): Int = state.getJSONArray("calls").strings().count { it == "inf:cards:act" || it == "inf:browser:take" }

    private fun bounds(): Rect = placeOf(PAGE) ?: throw AssertionError("The page is off the screen\n${dump()}")

    private val density: Float get() = instrumentation.targetContext.resources.displayMetrics.density

    private fun tablet(): Boolean = instrumentation.targetContext.resources.configuration.smallestScreenWidthDp >= 600

    private fun fits(page: JSONObject): Boolean {
        val shown = placeOf(PAGE) ?: return false
        return abs(page.getInt("width") - shown.width() / density) <= 1 && abs(page.getInt("height") - shown.height() / density) <= 1
    }

    private fun box(id: String, page: JSONObject): Point? {
        val box = page.getJSONObject("boxes").optJSONObject(id) ?: return null
        val shown = placeOf(PAGE) ?: return null
        return Point(shown.left + (box.getDouble("x") * density).toInt(), shown.top + (box.getDouble("y") * density).toInt())
    }

    /** A finger on one of the page's buttons, whose dialog or ask may stop the page from answering what it reads. */
    private fun press(id: String) {
        val reading = page("holding $id") { fits(it) && box(id, it) != null }
        drawn(PAGE)
        val at = box(id, reading)!!
        check(device.tapWhenStill(at.x, at.y)) { "The tap on $id was not sent" }
    }

    /** A finger on the picture where the page's own control stands. */
    private fun tapOnPage(id: String, reading: JSONObject) {
        CardNodes.awaitSettled()
        val at = box(id, reading) ?: throw AssertionError("$id is not on the page: $reading")
        check(device.tapWhenStill(at.x, at.y)) { "The tap on $id was not sent" }
        page("focused on $id") { it.optString("focus") == id }
    }

    /**
     * Words by a keyboard's own keys. In pieces, since one `input text` gives all its keys the time it started and
     * Android drops a key 10 seconds old, which an address's last ones reach on a slow emulator
     * (docs/testing/typed-keys.md).
     */
    private fun type(words: String) = words.chunked(8).forEach { device.executeShellCommand("input text $it") }

    /** Words as an on-screen keyboard hands them over: committed whole through the page view's own input connection. */
    private fun commit(words: String) = keyboard { it.commitText(words, 1) }

    /** Words an on-screen keyboard is still composing, which it has not committed. */
    private fun compose(words: String) = keyboard { it.setComposingText(words, 1) }

    private fun keyboard(hands: (InputConnection) -> Boolean) {
        var took = false
        instrumentation.runOnMainSync {
            val field = WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull { root: View ->
                root.findFocus()?.takeIf { root.hasWindowFocus() && it.onCheckIsTextEditor() }
            }
            took = field?.onCreateInputConnection(EditorInfo())?.let(hands) == true
        }
        assertTrue("No field took the keyboard's words\n${dump()}", took)
    }

    private fun typed(words: String) { page("holding ${words.length} characters") { it.optInt("typed") == words.length } }

    private companion object {
        val PAGE = By.res("browser-page")
        val TAB = By.res("browser-tab-page")
        /** The test site's own colors (tests/helpers/phoneBrowser.ts). */
        const val SITE_BACKGROUND = 0xf4f7f9
        const val SITE_BUTTON = 0x14507a
        /** How many last characters of a word are left composing. */
        const val COMPOSED = 4
        const val SIGN_IN = "card-action-sign-in"
        const val POLL_MS = 250L
        const val STEPS = "The harbour site asks for your password and the code it texts you."
    }
}
