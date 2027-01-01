package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.ZoneOffset

/**
 * INF-13695: what Android cards draw around their body, read as the iPhone kit's `CardValuesTests` reads them — the
 * person's steps and the crew's steps after a merge, the asked line — and the settings and browser lines of the
 * iPhone's card parts.
 */
class PhoneCardStepsTest {
    @Before fun words() = EnglishWords.use()

    private val step = PhoneJson.obj(
        "id" to JsonPrimitive("google-request"), "target" to JsonPrimitive("Google Cloud"),
        "title" to JsonPrimitive("Ask Google to verify the app's sign-in"),
        "consequence" to JsonPrimitive("Until Google answers, the Gemini sign-in cannot start."),
    )

    private fun card(vararg fields: Pair<String, JsonElement>) = PhoneCard.read(PhoneJson.obj(
        "id" to JsonPrimitive("plan"), "title" to JsonPrimitive("Plan: add the Gemini sign-in"), "author" to JsonPrimitive("crewmate"),
        "body" to JsonPrimitive("<p>Three parts.</p>"), "actions" to JsonArray(emptyList()), *fields,
    ))

    /** The iPhone's `planStepsDrawnInTheBodyLeaveTheLead`: a plan whose body holds its steps leaves them out of the lead. */
    @Test fun planStepsDrawnInTheBodyLeaveTheLead() {
        val moved = card(
            "body" to JsonPrimitive("""<p>Three parts.</p><section class="inf-plan-steps" data-inf-plan-steps><p>Steps only you can do</p></section>"""),
            "requiredActions" to JsonArray(listOf(step)),
        )
        assertEquals(emptyList<JsonElement>(), moved.captainSteps(merges = false))
        assertEquals(listOf(step), moved.captainSteps(merges = true))
        val earlier = card(
            "body" to JsonPrimitive("""<section class="inf-plan-parts" data-inf-plan-parts><ol></ol></section><p>Three parts.</p>"""),
            "requiredActions" to JsonArray(listOf(step)),
        )
        assertEquals(listOf(step), earlier.captainSteps(merges = false))
    }

    /** The Mac's `stepsWaitForMerge`: a merge button, a settle that merges, or the risk a merge card keeps once its buttons go. */
    @Test fun aCardMergesByItsButtonOrItsRisk() {
        fun button(effect: JsonElement) = "actions" to JsonArray(listOf(PhoneJson.obj("id" to JsonPrimitive("go"), "effect" to effect)))
        assertTrue(card(button(PhoneJson.obj("kind" to JsonPrimitive("merge")))).merges)
        assertTrue(card(button(PhoneJson.obj("kind" to JsonPrimitive("settle"), "mode" to JsonPrimitive("merge")))).merges)
        assertFalse(card(button(PhoneJson.obj("kind" to JsonPrimitive("settle"), "mode" to JsonPrimitive("discard")))).merges)
        assertTrue(card("risk" to PhoneJson.obj("declared" to PhoneJson.obj())).merges)
        assertFalse(card().merges)
    }

    /** The iPhone's `askedLineReadsTheSavedMessage` and `originLineNamesAutomationsClicksAndTasks`. */
    @Test fun askedLineNamesWhereTheWorkCameFrom() {
        val at = 1_793_200_200_000.0
        val utc = ZoneOffset.UTC
        fun line(vararg fields: Pair<String, JsonElement>) =
            card("asked" to PhoneJson.obj("at" to JsonPrimitive(at), *fields)).asked!!
        val message = "did something change about how we order the cards in the stack?\n\nkeep minimize as it is."
        val asked = line("text" to JsonPrimitive(message))
        assertEquals("did something change about how we order the cards in the stack? keep minimize as it is.", asked.words(open = false))
        assertEquals(message, asked.words(open = true))
        assertTrue(asked.label(now = at, zone = utc).startsWith("You asked\u2003"))
        assertTrue(asked.label(now = at + 3 * 86_400_000, zone = utc).contains(","))
        assertEquals("A picture", PhoneAsked(at, " ").words(open = false))
        assertNull(card().asked)

        val automation = line("text" to JsonPrimitive("Nightly product audit"), "kind" to JsonPrimitive("automation"))
        assertTrue(automation.label(now = at, zone = utc).startsWith("Run by an automation\u2003"))
        assertFalse(automation.inBubble)
        val click = line(
            "text" to JsonPrimitive("start them later"), "kind" to JsonPrimitive("chose"),
            "choice" to JsonPrimitive("File the picked improvements"), "through" to JsonPrimitive(2),
        )
        assertTrue(click.label(now = at, zone = utc).endsWith("\u2003through 2 tasks"))
        assertEquals("File the picked improvements\u2003start them later", click.words(open = false))
        val onCard = line(
            "text" to JsonPrimitive(""), "kind" to JsonPrimitive("chose"), "choice" to JsonPrimitive("Merge the pull request"),
            "card" to JsonPrimitive("Merge the meter fix"), "cardId" to JsonPrimitive("card-meter-fix"),
        )
        assertTrue(onCard.label(now = at, zone = utc).startsWith("You chose on “Merge the meter fix”\u2003"))
        assertEquals("card-meter-fix", onCard.cardId)
        val replied = line("text" to JsonPrimitive("update this"), "kind" to JsonPrimitive("replied"), "card" to JsonPrimitive("Release notes draft is ready"))
        assertTrue(replied.label(now = at, zone = utc).startsWith("You replied on “Release notes draft is ready”\u2003"))
        assertTrue(replied.inBubble)
        val from = line("text" to JsonPrimitive("Cut tonight's alpha"), "kind" to JsonPrimitive("from"), "key" to JsonPrimitive("INF-2081"))
        assertEquals("From INF-2081", from.label(now = at, zone = utc))
        assertFalse(from.inBubble)
    }

    /**
     * The Mac's `settingsRows`, as the iPhone's card thread folds them under a reply: a question reads its picked labels
     * and the words written in; a staged settings snapshot opens into one dotted row per leaf, sorted by key.
     */
    @Test fun settingsUnderAReplyReadAsTheMacFoldsThem() {
        val question = PhoneJson.obj(
            "name" to JsonPrimitive("tides"), "values" to JsonArray(listOf(JsonPrimitive("evening"))),
            "labels" to JsonArray(listOf(JsonPrimitive("The evening tide"))), "written" to JsonPrimitive("after the pilot boats"),
        )
        assertEquals(listOf(PhoneThreadSettings.Row("tides", "The evening tide, “after the pilot boats”")), PhoneThreadSettings.rows(listOf(question)))
        val empty = PhoneJson.obj("name" to JsonPrimitive("tides"), "values" to JsonArray(emptyList()))
        assertEquals(listOf(PhoneThreadSettings.Row("tides", "no answer")), PhoneThreadSettings.rows(listOf(empty)))
        val snapshot = PhoneJson.obj(
            "name" to JsonPrimitive("settings"), "json" to JsonPrimitive(true),
            "values" to JsonArray(listOf(JsonPrimitive("""{"quota":{"warnAt":80,"pause":false},"model":"Sonnet 5.5","ratio":0.5}"""))),
        )
        assertEquals(
            listOf("model" to "Sonnet 5.5", "quota.pause" to "false", "quota.warnAt" to "80", "ratio" to "0.5"),
            PhoneThreadSettings.rows(listOf(snapshot)).map { it.key to it.value },
        )
        assertEquals("tides", PhoneThreadSettings.rows(listOf(question, snapshot))[0].key)
        assertEquals("settings.model", PhoneThreadSettings.rows(listOf(question, snapshot))[1].key)
    }

    /** The iPhone's browser strip: a browser that restarted is no longer the card's; otherwise who drives it, or why it stopped. */
    @Test fun browserLineReadsWhoDrivesTheCardsBrowser() {
        val attachment = PhoneJson.obj(
            "kind" to JsonPrimitive("browser"), "taskId" to JsonPrimitive("phone-merge"),
            "session" to JsonPrimitive("browser-1"), "generation" to JsonPrimitive(2),
        )
        fun browser(vararg fields: Pair<String, JsonElement>) = PhoneJson.obj(
            "session" to JsonPrimitive("browser-1"), "generation" to JsonPrimitive(2), "site" to JsonPrimitive("charts.example.org"), *fields,
        )
        fun detail(browser: JsonElement, vararg fields: Pair<String, JsonElement>) = PhoneJson.obj("browser" to browser, *fields)
        assertEquals(PhoneRecord.BrowserLine.Stale, PhoneRecord.browserLine(attachment, detail(browser("generation" to JsonPrimitive(3)))))
        assertEquals(PhoneRecord.BrowserLine.Stale, PhoneRecord.browserLine(attachment, PhoneJson.obj()))
        assertEquals(
            PhoneRecord.BrowserLine.Stopped("charts.example.org", "idle"),
            PhoneRecord.browserLine(attachment, detail(browser("state" to JsonPrimitive("stopped"), "stopped" to JsonPrimitive("idle")))),
        )
        assertEquals(
            PhoneRecord.BrowserLine.Driven("charts.example.org", "captain"),
            PhoneRecord.browserLine(attachment, detail(browser("state" to JsonPrimitive("open"), "control" to JsonPrimitive("captain")))),
        )
        val turn = PhoneJson.obj("state" to JsonPrimitive("active"), "reason" to JsonPrimitive("turn"))
        assertEquals(PhoneRecord.BrowserLine.Driven("charts.example.org", "crewmate"), PhoneRecord.browserLine(attachment, detail(browser(), "workPosture" to turn)))
        val idle = PhoneJson.obj("state" to JsonPrimitive("idle"))
        assertEquals(PhoneRecord.BrowserLine.Driven("charts.example.org", "nobody"), PhoneRecord.browserLine(attachment, detail(browser(), "workPosture" to idle, "activity" to JsonPrimitive("running"))))
        assertEquals(PhoneRecord.BrowserLine.Driven("charts.example.org", "crewmate"), PhoneRecord.browserLine(attachment, detail(browser(), "activity" to JsonPrimitive("running"))))
        assertNull(PhoneRecord.browserLine(PhoneJson.obj("kind" to JsonPrimitive("file")), detail(browser())))
    }
}
