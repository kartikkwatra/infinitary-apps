package com.getinfinitary.kit

import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * INF-10376's goal: "The settled level goes to anonymous diagnostics where diagnostics are on". The phone hands the
 * crew scene's settled level to its computer, which alone decides whether it leaves, and only to a computer that takes
 * the event (`contract-changes/phone-scene-level.md`) with full access; any other is sent nothing.
 */
class PhoneDiagnosticsTest {
    private val mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio")

    @Before fun words() = EnglishWords.use()

    private fun TestScope.session(computer: StandInComputer, run: PhoneRunFacts? = null) = PhoneSession(
        mac = mac,
        dialer = { computer },
        scope = backgroundScope,
        appVersion = "1.0.0",
        now = { testScheduler.currentTime },
        wall = { testScheduler.currentTime },
        random = { 1.0 },
        decoding = StandardTestDispatcher(testScheduler),
        run = run,
    )

    private fun TestScope.reach(computer: StandInComputer, session: PhoneSession, access: String, laterChanges: List<String>) {
        session.start(); runCurrent()
        // A home lists both names in `laterChanges`: neither is among the names listed first (changesListedFirst.ts).
        computer.welcome(seq = 0, catchUp = "reload", access = access, laterChanges = laterChanges); runCurrent()
        computer.answer(); runCurrent()
    }

    private fun StandInComputer.handed() = invokes.filter { it["channel"].text == PhoneDiagnosticEvent.request }

    @Test fun aSettledLevelWaitsUntilTheComputerIsInReachThenGoesWithOnlyTheKindAndLevel() = runTest {
        val computer = StandInComputer()
        val session = session(computer)
        session.noteSceneLevel("light", PhoneDiagnosticDevice.`android_phone`)
        reach(computer, session, "full", listOf(PhoneContract.androidSystem, PhoneContract.phoneSceneLevel))
        val handed = computer.handed()
        assertEquals(1, handed.size)
        val event = handed.single()["args"]!!.list.single()
        assertEquals("ios_scene_level", event["name"].text)
        assertEquals(PhoneJson.parse("""{"device":"android_phone","level":"light"}"""), event["data"])
        assertEquals("1.0.0", event["version"].text)
        assertEquals(setOf("name", "data", "version", "at"), (event as JsonObject).keys)

        session.noteSceneLevel("lean", PhoneDiagnosticDevice.`android_tablet`)
        runCurrent()
        assertEquals(PhoneJson.parse("""{"device":"android_tablet","level":"lean"}"""), computer.handed().last()["args"]!!.list.single()["data"])
    }

    @Test fun aComputerWithoutTheChangeOrWithReadAccessIsSentNothing() = runTest {
        val older = StandInComputer()
        val first = session(older)
        first.noteSceneLevel("full", PhoneDiagnosticDevice.`android_phone`)
        reach(older, first, "full", listOf(PhoneContract.androidSystem))
        assertEquals(0, older.handed().size)

        val reading = StandInComputer()
        val second = session(reading)
        second.noteSceneLevel("full", PhoneDiagnosticDevice.`android_phone`)
        reach(reading, second, "read", listOf(PhoneContract.androidSystem, PhoneContract.phoneSceneLevel))
        assertEquals(0, reading.handed().size)
    }

    private fun facts(onTold: () -> Unit = {}) =
        PhoneRunFacts(36, PhoneDiagnosticLastRun.`crash`, onTold) { PhoneDiagnosticDevice.`android_phone` }

    private fun StandInComputer.said() = handed().map { it["args"]!!.list.single() }.map { it["name"].text to it["data"] }

    /**
     * INF-23334: "A computer from before the change is never sent what it would refuse", and each use event carries both
     * facts. Bounded check: every phone event to a computer listing every subset of the three changes it reads events
     * by, with full access and with read access. Each expected answer is typed from `contract-changes/`.
     */
    @Test fun aComputerIsSentOnlyWhatItsChangesCover() = runTest {
        val changes = listOf(PhoneContract.androidSystem, PhoneContract.phoneSceneLevel, PhoneContract.androidRunFacts)
        val use = PhoneDiagnosticEvent.entries - PhoneDiagnosticEvent.`sceneLevel`
        for (subset in 0 until (1 shl changes.size)) for (access in listOf("full", "read")) {
            val listed = changes.filterIndexed { at, _ -> subset and (1 shl at) != 0 }
            val computer = StandInComputer()
            val session = session(computer, facts())
            use.forEach(session::noteUsage)
            session.noteSceneLevel("lean", PhoneDiagnosticDevice.`android_phone`)
            reach(computer, session, access, listed)
            val android = access == "full" && PhoneContract.androidSystem in listed
            val data = if (PhoneContract.androidRunFacts in listed) """{"device":"android_phone","android_api":36,"last_run":"crash"}"""
            else """{"device":"android_phone"}"""
            val expected = buildList {
                if (android) use.forEach { add(it.raw to PhoneJson.parse(data)) }
                if (android && PhoneContract.phoneSceneLevel in listed)
                    add("ios_scene_level" to PhoneJson.parse("""{"device":"android_phone","level":"lean"}"""))
            }
            assertEquals("$access $listed", expected, computer.said())
        }
    }

    /**
     * INF-23334: the next start after a crash hands it over. The word counts as told only once a computer that takes
     * the facts answered the start, which crashes are counted from (docs/sharing.md): a refusal, an older computer, or an
     * answer to joining or to a message alone leaves it for a later start.
     */
    @Test fun theLastRunCountsAsToldOnlyOnceAComputerAnsweredTheStartThatSaidIt() = runTest {
        val start = listOf(PhoneDiagnosticEvent.`launch`, PhoneDiagnosticEvent.`opened`)
        suspend fun told(listed: List<String>, ok: Boolean, events: List<PhoneDiagnosticEvent> = start): Int {
            var told = 0
            val computer = StandInComputer()
            val session = session(computer, facts { told += 1 })
            events.forEach(session::noteUsage)
            reach(computer, session, "full", listed)
            assertEquals("Nothing is told before an answer", 0, told)
            for (event in computer.handed()) {
                if (ok) computer.frame("t" to "result", "id" to event["id"].whole, "ok" to true, "value" to null)
                else computer.frame("t" to "result", "id" to event["id"].whole, "ok" to false, "error" to "refused")
            }
            runCurrent()
            return told
        }
        val current = listOf(PhoneContract.androidSystem, PhoneContract.androidRunFacts)
        assertEquals(1, told(current, ok = true))
        assertEquals(0, told(current, ok = false))
        assertEquals(0, told(listOf(PhoneContract.androidSystem), ok = true))
        for (event in PhoneDiagnosticEvent.entries - PhoneDiagnosticEvent.`launch` - PhoneDiagnosticEvent.`sceneLevel`)
            assertEquals(event.raw, 0, told(current, ok = true, listOf(event)))
    }

    /** INF-23334: "message sent, card answered", which count, as on the iPhone, once the computer accepted the change. */
    @Test fun aMessageAndAnAnswerAreNotedOnceTheComputerAcceptedThem() = runTest {
        val computer = StandInComputer()
        val session = session(computer, facts())
        reach(computer, session, "full", listOf(PhoneContract.androidSystem, PhoneContract.androidRunFacts))

        suspend fun answered(value: Any?, change: suspend () -> Unit) {
            val sent = backgroundScope.async { runCatching { change() } }
            runCurrent()
            computer.frame("t" to "result", "id" to computer.invokes.last()["id"].whole, "ok" to true, "value" to value)
            runCurrent()
            sent.await()
        }
        val refusal = mapOf("refusal" to "The card changed")
        val press = PhoneIntent.Kind.Choose("c-chart", "life-chart-1", "offer-chart-1")
        val answer: suspend () -> Unit = { session.change(press, PhoneCardRequest.`act`, listOf("c-chart", "go").map(::JsonPrimitive)) }
        val send: suspend () -> Unit = { session.change(PhoneIntent.Kind.Send("Hello", null), PhoneRequest.`converse`, listOf(JsonPrimitive("Hello"))) }
        answered(refusal, answer)
        answered(refusal, send)
        assertEquals("A refused change is no use", emptyList<String>(), computer.said().map { it.first })
        answered(null, answer)
        answered(null, send)
        assertEquals(listOf("ios_card_answered", "ios_message_sent"), computer.said().map { it.first })
    }
}
