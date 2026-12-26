package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Base64

/**
 * A call from the phone (docs/live-voice.md, "From a phone"), the iPhone's `PhoneCallTests`: the captain's "it should
 * feel like a phone call with the first mate", and the plan's rule that the microphone is open only while a call is on.
 */
class PhoneCallTest {
    @Before fun words() = EnglishWords.use()

    /** The home's side, answering when a test says so, and what it was asked. */
    private class Home : PhoneCallLink {
        val voices = ArrayDeque<CompletableDeferred<String>>()
        val starts = ArrayDeque<CompletableDeferred<PhoneCallStarted>>()
        val started = mutableListOf<String>()
        val spoke = mutableListOf<ByteArray>()
        val cards = mutableListOf<String?>()
        val ended = mutableListOf<String>()
        val startCards = mutableListOf<String?>()

        override suspend fun liveVoiceState(): String = CompletableDeferred<String>().also(voices::add).await()
        override suspend fun startCall(card: String?): PhoneCallStarted {
            startCards += card; started += "call-${started.size + 1}"
            return CompletableDeferred<PhoneCallStarted>().also(starts::add).await()
        }
        override suspend fun sendSpeech(callId: String, pcm: ByteArray): Double? { spoke += pcm; return null }
        override suspend fun showOnCall(callId: String, card: String?) { cards += card }
        val moved = mutableMapOf<String, PhoneVoiceMoved>()
        override suspend fun answerMove(callId: String, moveId: String, moved: PhoneVoiceMoved) { this.moved[moveId] = moved }
        val outputs = mutableListOf<String>()
        override suspend fun tellOutput(callId: String, output: PhoneCallOutput) { outputs += "$callId ${output.wire}" }
        override suspend fun endCall(callId: String) { ended += callId }
    }

    /** The phone's sound: `start` and the microphone's question settle when a test says so. */
    private class Sound : PhoneCallAudio {
        val asked = ArrayDeque<CompletableDeferred<Boolean>>()
        val opening = ArrayDeque<CompletableDeferred<Unit>>()
        var open = false
        /** On from the moment the sound starts to open, as a phone's is. */
        var microphone = false
        var hear: ((FloatArray) -> Unit)? = null
        var lost: (() -> Unit)? = null
        var output: ((PhoneCallOutput) -> Unit)? = null
        val played = mutableListOf<Int>()
        override val speaking = false
        override val level = 0.0
        override suspend fun allowed(): Boolean = CompletableDeferred<Boolean>().also(asked::add).await()
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {
            microphone = true; this.hear = hear; this.lost = lost; output = played
            try { CompletableDeferred<Unit>().also(opening::add).await() } catch (error: Throwable) { microphone = false; throw error }
            open = true
        }
        override fun play(pcm: ByteArray) { played += pcm[0].toInt() }
        override fun cut() {}
        override fun stop() { open = false; microphone = false }
    }

    private class Bench {
        private val scheduler = TestCoroutineScheduler()
        private val scope = CoroutineScope(StandardTestDispatcher(scheduler) + SupervisorJob())
        val home = Home()
        val sound = Sound()
        val call = PhoneCall(scope, home) { 0 }.also { it.audio = sound }

        fun settle() = scheduler.runCurrent()
        fun press(card: String? = null) { call.start(card); settle() }
        /** Answers the oldest thing owed. */
        fun answer(yes: Boolean = true) {
            when {
                sound.asked.isNotEmpty() -> sound.asked.removeFirst().complete(yes)
                sound.opening.isNotEmpty() -> sound.opening.removeFirst().let { if (yes) it.complete(Unit) else it.completeExceptionally(PhoneError.Unavailable) }
                home.voices.isNotEmpty() -> home.voices.removeFirst().complete(if (yes) "ready" else "unavailable")
                home.starts.isNotEmpty() -> home.starts.removeFirst()
                    .complete(if (yes) PhoneCallStarted(true, home.started.last()) else PhoneCallStarted(false, reason = "busy"))
            }
            settle()
        }
        val owes: Boolean get() = sound.asked.isNotEmpty() || sound.opening.isNotEmpty() || home.voices.isNotEmpty() || home.starts.isNotEmpty()
        /** The voice, the microphone, the start and the sound, all answered yes. */
        fun connect(card: String? = null) { press(card); repeat(4) { answer() } }
        fun push(live: PhoneCallLive) { home.started.lastOrNull()?.let { call.heard(it, live) }; settle() }
        fun speak(samples: Int = 1600) { sound.hear?.invoke(FloatArray(samples) { 0.5f }); settle() }
        fun close() = scope.cancel()
    }

    private fun silent(pcm: ByteArray) = pcm.all { it == 0.toByte() }

    // INF-16277's plan, part iphone-call-speaker: the phone tells the home "their output kind at the call's start and on
    // each change (loudspeaker, earpiece, wired, Bluetooth, other; never a device name)".
    @Test fun tellsTheHomeWhereTheVoicePlaysAtTheStartAndOnEachChange() {
        val bench = Bench()
        bench.connect()
        bench.sound.output?.invoke(PhoneCallOutput.Loudspeaker)
        bench.sound.output?.invoke(PhoneCallOutput.Loudspeaker)
        bench.sound.output?.invoke(PhoneCallOutput.Bluetooth)
        bench.settle()
        bench.call.hangUp()
        bench.sound.output?.invoke(PhoneCallOutput.Wired)
        bench.settle()
        assertEquals(listOf("call-1 loudspeaker", "call-1 bluetooth"), bench.home.outputs)
        bench.close()
    }

    // The same part: "follow docs/contract.md for any new call field", so a home whose welcome lacks `call-output`, which
    // answers no such request, is never asked it.
    @Test fun tellsWhereTheVoicePlaysOnlyToAHomeThatKeepsIt() = runTest {
        for (takes in listOf(true, false)) {
            val computer = StandInComputer(mapOf(PhoneRequest.`callOutput`.raw to StandInComputer.json(mapOf("ok" to true))))
            val session = PhoneSession(
                mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
                dialer = { computer },
                scope = backgroundScope, appVersion = "1.0.0",
                now = { testScheduler.currentTime }, wall = { testScheduler.currentTime }, random = { 1.0 },
                decoding = StandardTestDispatcher(testScheduler),
            )
            session.start(); runCurrent()
            while (computer.sent.isEmpty()) { advanceTimeBy(1_000); runCurrent() }
            val lists = listOf(PhoneContract.callsOffered) + if (takes) listOf(PhoneContract.callOutput) else emptyList()
            computer.welcome(seq = 0, catchUp = "reload", changes = lists); runCurrent()
            repeat(3) { computer.answer(); runCurrent() }
            assertTrue("Out of reach, a home that keeps it: $takes", session.reach.value == PhoneReach.InReach)
            val told = backgroundScope.launch { session.callLink.tellOutput("call-1", PhoneCallOutput.Earpiece) }
            runCurrent(); computer.answer(); runCurrent()
            val asked = computer.invokes.filter { it["channel"].text == PhoneRequest.`callOutput`.raw }
                .map { invoke -> (invoke["args"] as JsonArray).joinToString(" ") { (it as JsonPrimitive).content } }
            assertEquals("A home that keeps it: $takes", if (takes) listOf("call-1 earpiece") else emptyList(), asked)
            assertTrue("Still waiting, a home that keeps it: $takes", told.isCompleted)
            computer.inbox.close(); runCurrent()
            session.stop(); runCurrent()
        }
    }

    /** A phone on a call with a computer that answers its speech only when told to, as when the answers wait behind a long board. */
    private class Spoken(private val test: TestScope) {
        private val computer = StandInComputer(mapOf(
            PhoneRequest.`callShown`.raw to StandInComputer.json(mapOf("shown" to true)),
            PhoneRequest.`liveVoice`.raw to StandInComputer.json(mapOf("state" to "ready")),
            PhoneRequest.`callStart`.raw to StandInComputer.json(mapOf("started" to true, "callId" to "call-1")),
        ))
        private val sound = Sound()
        private val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { computer },
            scope = test.backgroundScope, appVersion = "1.0.0",
            now = { test.testScheduler.currentTime }, wall = { test.testScheduler.currentTime }, random = { 1.0 },
            decoding = StandardTestDispatcher(test.testScheduler),
        )
        private val speech get() = computer.invokes.filter { it["channel"].text == PhoneRequest.`callAudio`.raw }
        /** When the computer heard each piece, on a clock of its own that only keeps the phone's pace. */
        private val heardAt = mutableListOf<Long>()
        private var said = 0
        private var answered = 0
        /** The pieces of speech the computer heard, in order. */
        val heard: List<String> get() = speech.map { it["args"].list.last().text.orEmpty() }

        init {
            session.call.audio = sound
            session.start(); test.runCurrent()
            while (computer.sent.isEmpty()) { test.advanceTimeBy(1_000); test.runCurrent() }
            computer.welcome(seq = 0, catchUp = "reload", changes = listOf(PhoneContract.callsOffered)); test.runCurrent()
            repeat(3) { computer.answer(); test.runCurrent() }
            session.call.start(null); test.runCurrent()
            computer.answer(only = PhoneRequest.`liveVoice`.raw); test.runCurrent()
            sound.asked.removeFirst().complete(true); test.runCurrent()
            computer.answer(only = PhoneRequest.`callStart`.raw); test.runCurrent()
            sound.opening.removeFirst().complete(Unit); test.runCurrent()
        }

        /** Says pieces unlike any other and gives them as the computer would hear them. */
        fun speak(pieces: Int): List<String> = List(pieces) {
            test.advanceTimeBy(100)
            said += 1
            val samples = FloatArray(1600) { said / 1000f }
            sound.hear?.invoke(samples); test.runCurrent()
            while (heardAt.size < speech.size) heardAt += test.testScheduler.currentTime + 7_000_000
            Base64.getEncoder().encodeToString(PhoneSpeechGate.pcm16(samples))
        }
        /** The computer answers what it heard, or only the first pieces of it, saying when it heard each. */
        fun answer(first: Int = Int.MAX_VALUE) {
            for (at in answered until minOf(speech.size.toLong(), answered + first.toLong()).toInt()) {
                computer.frame("t" to "result", "id" to speech[at]["id"].whole, "ok" to true, "value" to StandInComputer.json(mapOf("ok" to true, "heardAt" to heardAt[at])))
                answered += 1
            }
            test.runCurrent()
        }
        fun close() { computer.inbox.close(); test.runCurrent(); session.stop(); test.runCurrent() }
    }

    // Two traced calls lost up to three seconds of speech right after the 20th piece, as a lab call does while the home's
    // answers wait behind a long board. The second long board finds the phone as patient as the first.
    @Test fun everyPieceOfSpeechLeavesWhileTheHomesAnswersAreLate() = runTest {
        val spoken = Spoken(this)
        val said = mutableListOf<String>()
        repeat(2) {
            said += spoken.speak(70)
            assertEquals(said, spoken.heard)
            spoken.answer()
        }
        spoken.close()
    }

    // A lab call lost 2.5 s of speech behind two long answers in a row: the few answers between them read as a slow
    // upload, though the home had heard every piece on time.
    @Test fun everyPieceLeavesWhenAFewAnswersComeBetweenTwoLongOnes() = runTest {
        val spoken = Spoken(this)
        val said = spoken.speak(48).toMutableList()
        spoken.answer(first = 11)
        said += spoken.speak(50)
        assertEquals(said, spoken.heard)
        spoken.close()
    }

    // Speech the home never answers would pile up for as long as the stall lasts, and all be heard that late.
    @Test fun speechStopsLeavingEightSecondsIntoAStallAndLeavesAgainAfterIt() = runTest {
        val spoken = Spoken(this)
        val stalled = spoken.speak(100)
        assertEquals(stalled.take(80), spoken.heard)
        spoken.answer()
        val later = spoken.speak(1)
        assertEquals(stalled.take(80) + later, spoken.heard)
        spoken.close()
    }

    /**
     * Says `pieces` over an upload that carries `share` of a piece in the time it takes to say one, after a stall that
     * lasts `stall` pieces, to a home that says when it heard each or one that does not. Gives, piece by piece, whether
     * it left and how many were then on their way.
     */
    private fun spoken(pieces: Int, share: Double, stall: Int = 0, says: Boolean): List<Pair<Boolean, Int>> {
        val speech = PhoneSpeechOnItsWay()
        val onTheirWay = ArrayDeque<Int>()
        var carried = 0.0
        return List(pieces) { piece ->
            val left = speech.leaves()
            if (left) onTheirWay += piece
            carried = if (piece < stall || onTheirWay.isEmpty()) 0.0 else carried + share
            while (carried >= 1 && onTheirWay.isNotEmpty()) {
                carried -= 1
                val took = (piece - onTheirWay.removeFirst()) * 100.0
                speech.answered(if (says) took + 7_000_000 else null)
            }
            left to onTheirWay.size
        }
    }

    // A lab call over a slow Tailscale upload ran a minute late and then ended by itself while nothing held its speech
    // back. The speech on its way is what the person is heard late by.
    @Test fun anUploadSlowerThanSpeechHoldsNoMoreThanTwoSecondsForLong() {
        for (share in listOf(0.2, 0.45, 0.7, 0.9)) for (says in listOf(true, false)) {
            val minutes = spoken(3000, share, says = says)
            assertTrue("$share $says", minutes.maxOf { it.second } <= 30)
            assertTrue("$share $says", minutes.drop(600).maxOf { it.second } <= 20)
            // It still sends all the upload carries.
            assertTrue("$share $says", minutes.count { it.first } >= share * 3000 - 1)
        }
    }

    @Test fun aStallOfFiveSecondsLosesNothing() {
        for (says in listOf(true, false)) assertTrue("$says", spoken(200, share = 5.0, stall = 50, says = says).all { it.first })
    }

    private enum class Event { Press, Yes, No, Named, HangUp, Left, Drop, Mute, Speak }

    /** What a first mate's computer says of calls when the phone reaches it. */
    private enum class Build { Alpha, Stable, BeforeCalls }

    // Formal verification, bounded: the captain's "let's gate this to alpha builds for now", over every order of up to
    // three computers a phone reaches in turn: an alpha, a stable release and one from before calls.
    @Test fun aCallIsOfferedOnlyWhileTheComputerInReachOffersCalls() = runTest {
        var orders = listOf(emptyList<Build>())
        repeat(3) { orders = orders + orders.flatMap { order -> Build.entries.map { order + it } } }
        orders = orders.distinct().filter { it.isNotEmpty() }
        assertEquals(3 + 9 + 27, orders.size)
        for (order in orders) {
            val computers = order.map { build -> StandInComputer(mapOf(PhoneRequest.`callShown`.raw to StandInComputer.json(mapOf("shown" to (build == Build.Alpha))))) }
            val dials = ArrayDeque(computers)
            val session = PhoneSession(
                mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
                dialer = { dials.removeFirstOrNull() ?: throw PhoneSocketEnded(null) },
                scope = backgroundScope, appVersion = "1.0.0",
                now = { testScheduler.currentTime }, wall = { testScheduler.currentTime }, random = { 1.0 },
                decoding = StandardTestDispatcher(testScheduler),
            )
            session.start(); runCurrent()
            order.forEachIndexed { index, build ->
                val at = "${order.take(index + 1)}"
                val computer = computers[index]
                while (computer.sent.isEmpty()) { advanceTimeBy(1_000); runCurrent() }
                val lists = if (build == Build.BeforeCalls) emptyList() else listOf(PhoneContract.callsOffered)
                computer.welcome(seq = 0, catchUp = "reload", changes = lists); runCurrent()
                if (index == 0) assertFalse("Offered before the computer said so, at $at", session.homeOffersCalls.value)
                repeat(3) { computer.answer(); runCurrent() }
                assertTrue("Out of reach at $at", session.reach.value == PhoneReach.InReach)
                assertEquals("Calls offered at $at", build == Build.Alpha, session.homeOffersCalls.value)
                assertEquals("Asked at $at", build != Build.BeforeCalls, computer.invokes.any { it["channel"].text == PhoneRequest.`callShown`.raw })
                computer.inbox.close(); runCurrent()
            }
            session.stop(); runCurrent()
        }
    }

    // The goal's "using the live voice model picked on the home computer": a home answers a phone that does not list this
    // change as if a voice from OpenAI, Amazon Bedrock or OpenRouter were never picked.
    @Test fun thePhoneReadsAPickFromEveryVoiceProvider() = runTest {
        val computer = StandInComputer(emptyMap())
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { computer },
            scope = backgroundScope, appVersion = "1.0.0",
            now = { testScheduler.currentTime }, wall = { testScheduler.currentTime }, random = { 1.0 },
            decoding = StandardTestDispatcher(testScheduler),
        )
        session.start(); runCurrent()
        val hello = computer.sent.first { it["t"].text == "hello" }
        assertTrue("The greeting lists the voices' providers", hello["changes"].list.any { it.text == PhoneContract.liveVoiceSources })
        // INF-15533's plan, part voice-phone-calls: the home sends this phone's call the voice's moves and lights.
        assertTrue("The greeting lists the voice's moves", hello["changes"].list.any { it.text == PhoneContract.callVoiceMoves })
        assertTrue("The greeting lists held presses", hello["changes"].list.any { it.text == PhoneContract.callVoiceHeldPresses })
        session.stop(); runCurrent()
    }

    // INF-15533's plan, part voice-phone-calls: the phone holding the call runs the voice's moves on its own cards and
    // answers each, in the order the voice made them.
    @Test fun runsTheVoicesMovesInOrderAndAnswersEach() {
        val bench = Bench()
        bench.connect("card-footer")
        val ran = mutableListOf<String>()
        bench.call.mover = { move ->
            ran += move.move
            if (move.move == "cards.go-to") PhoneVoiceMoved.Ran("card-release", "aside") else PhoneVoiceMoved.Refused(PhoneVoiceMoveRefusal.noOtherCard)
        }
        bench.push(PhoneCallLive.Move(PhoneVoiceMove("move-1", "cards.go-to", "release day")))
        bench.push(PhoneCallLive.Move(PhoneVoiceMove("move-2", "cards.next")))
        assertEquals(listOf("cards.go-to", "cards.next"), ran)
        assertEquals(
            mapOf("move-1" to PhoneVoiceMoved.Ran("card-release", "aside"), "move-2" to PhoneVoiceMoved.Refused("No other card is on the stack")),
            bench.home.moved,
        )
        bench.close()
    }

    @Test fun answersNothingForAMoveOnACallThatEndedWhileItRan() {
        val bench = Bench()
        bench.connect()
        val running = CompletableDeferred<Unit>()
        bench.call.mover = { running.await(); PhoneVoiceMoved.Ran(null) }
        bench.push(PhoneCallLive.Move(PhoneVoiceMove("move-1", "cards.next")))
        bench.call.hangUp()
        running.complete(Unit); bench.settle()
        assertTrue(bench.home.moved.isEmpty())
        // A move named for a call that is not this phone's runs nothing.
        bench.connect()
        var moves = 0
        bench.call.mover = { moves += 1; PhoneVoiceMoved.Ran(null) }
        bench.call.heard("another-call", PhoneCallLive.Move(PhoneVoiceMove("move-2", "cards.next"))); bench.settle()
        assertEquals(0, moves)
        assertTrue(bench.home.moved.isEmpty())
        bench.close()
    }

    @Test fun aMoveWithNoHomeDrawnSaysNoCardIsInFront() {
        val bench = Bench()
        bench.connect()
        bench.push(PhoneCallLive.Move(PhoneVoiceMove("move-1", "cards.next")))
        assertEquals(mapOf("move-1" to PhoneVoiceMoved.Refused("No card is in front")), bench.home.moved)
        bench.close()
    }

    // INF-15533's plan: the button held for the captain's click is lit while the voice waits for their yes.
    @Test fun lightsTheArmedButtonUntilTheHomePutsItOutOrTheCallEnds() {
        val bench = Bench()
        bench.connect("card-footer")
        bench.push(PhoneCallLive.Armed(PhoneCallArmed("card-footer", "monday")))
        assertEquals(PhoneCallArmed("card-footer", "monday"), bench.call.shown.value.armed)
        bench.push(PhoneCallLive.Armed(null))
        assertNull(bench.call.shown.value.armed)
        bench.push(PhoneCallLive.Armed(PhoneCallArmed("card-footer", "merge")))
        bench.call.hangUp()
        assertNull(bench.call.shown.value.armed)
        bench.close()
    }

    // Go to a card matches as the window does: the title holding most of the spoken words, each a word's start.
    @Test fun goesToTheCardWhoseTitleHoldsMostOfTheSpokenWords() {
        val cards = listOf("card-footer" to "Merge the footer fix?", "card-release" to "Pick the release day", "card-day" to "Plan the day")
        assertEquals("card-release", PhoneVoiceMoves.goTo("the release day", cards))
        assertEquals("card-footer", PhoneVoiceMoves.goTo("footer", cards))
        assertEquals("card-release", PhoneVoiceMoves.goTo("Rel", cards))
        // A tie goes to the first card in the list.
        assertEquals("card-release", PhoneVoiceMoves.goTo("day", cards))
        assertNull(PhoneVoiceMoves.goTo("budget", cards))
    }

    // The home reads `inf:call:moved` strictly (`callMovedSchema`), so each answer has exactly the window's shape.
    @Test fun answersAMoveInTheShapeTheHomeReads() {
        assertEquals(PhoneJson.parse("""{"ran":true,"cardId":"card-release","from":"aside"}"""), PhoneVoiceMoved.Ran("card-release", "aside").payload)
        assertEquals(PhoneJson.parse("""{"ran":true,"cardId":null}"""), PhoneVoiceMoved.Ran(null).payload)
        assertEquals(PhoneJson.parse("""{"ran":false,"refusal":"No card is new"}"""), PhoneVoiceMoved.Refused(PhoneVoiceMoveRefusal.noNewCard).payload)
    }

    // Formal verification, bounded: from every point of a call (idle, each step of connecting, live, muted), every order
    // of up to four presses, answers, refusals, drops and microphone frames.
    @Test fun theMicrophoneReachesTheHomeOnlyWhileACallIsOnAndOpen() {
        var tails = listOf(emptyList<Event>())
        repeat(4) { tails = tails.flatMap { tail -> Event.entries.map { tail + it } } }
        var orders = 0
        for (steps in 0..6) for (tail in tails) {
            val at = "$tail from step $steps"
            val bench = Bench()
            val call = bench.call
            if (steps > 0) bench.press()
            repeat(steps.coerceIn(1, 5) - 1) { bench.answer() }
            var mutePresses = 0
            var dropped = false
            if (steps == 6) { call.toggleMute(); mutePresses = 1 }
            for (event in tail) {
                val sent = bench.home.spoke.size
                val wasOpen = bench.sound.open
                when (event) {
                    Event.Press -> { if (!call.on) mutePresses = 0; bench.press() }
                    Event.Yes -> bench.answer()
                    Event.No -> bench.answer(false)
                    Event.Named -> bench.push(PhoneCallLive.Connecting)
                    Event.HangUp -> { call.hangUp(); bench.settle() }
                    Event.Left -> { call.left(); bench.settle() }
                    Event.Drop -> { dropped = true; call.dropped(); bench.settle() }
                    Event.Mute -> { if (call.on) mutePresses += 1; call.toggleMute() }
                    // A frame may still arrive after the sound was stopped.
                    Event.Speak -> bench.speak()
                }
                val said = bench.home.spoke.drop(sent).any { !silent(it) }
                assertEquals("speech sent after $at", event == Event.Speak && wasOpen && mutePresses % 2 == 0, said)
                if (event in setOf(Event.HangUp, Event.Left, Event.Drop)) assertFalse("still on after $event in $at", call.on)
                if (!call.on) assertFalse("the microphone is on with no call after $event in $at", bench.sound.microphone)
            }
            while (bench.owes) bench.answer()
            assertEquals("the sound is open as the call is on after $at", call.on, bench.sound.open)
            assertEquals("the microphone is on as the call is after $at", call.on, bench.sound.microphone)
            // The home ends a call itself when its phone goes; every other call hung up here is ended there.
            call.hangUp(); bench.settle()
            if (!dropped && Event.No !in tail) assertEquals("ended at the home after $at", bench.home.started.toSet(), bench.home.ended.toSet())
            bench.close()
            orders += 1
        }
        assertEquals(7 * 9 * 9 * 9 * 9, orders)
    }

    @Test fun muteSendsASecondOfSilenceAndNothingSaidBeforeOrAfterIt() {
        val bench = Bench()
        bench.connect()
        bench.speak(samples = 800)
        bench.call.toggleMute()
        repeat(15) { bench.speak() }
        // A second at 16 kHz, 16-bit: 32,000 bytes, none of them speech.
        assertEquals(32_000, bench.home.spoke.sumOf { it.size })
        assertTrue(bench.home.spoke.all(::silent))
        bench.call.toggleMute()
        bench.speak()
        assertFalse(silent(bench.home.spoke.last()))
    }

    @Test fun speechIsSentAsSixteenBitLittleEndian() {
        assertArrayEquals(byteArrayOf(0, 0, -1, 0x7f, 0x01, -128, -1, 0x7f), PhoneSpeechGate.pcm16(floatArrayOf(0f, 1f, -1f, 2f)))
    }

    @Test fun theTimerReadsMinutesThenHours() {
        assertEquals(listOf("0:07", "12:40", "1:02:09"), listOf(7_900L, 760_000L, 3_729_000L).map(PhoneCall::length))
    }

    @Test fun theCardInFrontFollowsTheCallAndOneChangedWhileItOpenedIsSentOnce() {
        val bench = Bench()
        bench.press("a")
        bench.answer(); bench.answer()
        bench.call.show("b")
        bench.settle()
        assertEquals(emptyList<String?>(), bench.home.cards)
        bench.answer(); bench.answer()
        bench.call.show("b")
        bench.call.show(null)
        bench.settle()
        assertEquals(listOf("a"), bench.home.startCards)
        assertEquals(listOf("b", null), bench.home.cards)
    }

    @Test fun aCallSaysWhyItCouldNotStartOrStopped() {
        fun problem(steps: Bench.() -> Unit): PhoneCall.Problem? {
            val bench = Bench()
            bench.press(); bench.steps()
            assertFalse(bench.call.on)
            return bench.call.shown.value.problem
        }
        fun Bench.answers(vararg yes: Boolean) = yes.forEach(::answer)
        assertEquals(PhoneCall.Problem.Unavailable, problem { answers(false) })
        assertEquals(PhoneCall.Problem.Microphone, problem { answers(true, false) })
        assertEquals(PhoneCall.Problem.Busy, problem { answers(true, true, false) })
        assertEquals(PhoneCall.Problem.NotStarted, problem { answers(true, true, true, false) })
        assertEquals(PhoneCall.Problem.NotStarted, problem { call.dropped() })
        assertEquals(PhoneCall.Problem.Dropped, problem { answers(true, true, true, true); push(PhoneCallLive.Ended("provider-closed")) })
        assertNull(problem { answers(true, true, true, true); push(PhoneCallLive.Ended("hung-up")) })
        assertEquals(PhoneCall.Problem.Left, problem { answers(true, true, true, true); call.left() })
        assertEquals(PhoneCall.Problem.Dropped, problem { answers(true, true, true, true); sound.lost?.invoke() })
        // The phone took the sound away while it opened, so the call never came on.
        assertEquals(PhoneCall.Problem.NotStarted, problem { answers(true, true, true); sound.lost?.invoke() })
    }

    @Test fun speechThatArrivesBeforeTheLoudspeakerOpensIsPlayedOnceItDoesUnlessTheCaptainTalkedOverIt() {
        val bench = Bench()
        bench.press()
        repeat(3) { bench.answer() }
        bench.push(PhoneCallLive.Audio(byteArrayOf(1))); bench.push(PhoneCallLive.Cut); bench.push(PhoneCallLive.Audio(byteArrayOf(2)))
        assertEquals(emptyList<Int>(), bench.sound.played)
        bench.answer()
        bench.push(PhoneCallLive.Audio(byteArrayOf(3)))
        assertEquals(listOf(2, 3), bench.sound.played)
    }

    @Test fun theCaptionGivesWayToTheRoundItsWordsBecame() {
        val captions = PhoneCallCaptions()
        captions.heard(" What is waiting? "); captions.said("Two "); captions.said("cards.")
        assertEquals(PhoneCallCaption("What is waiting?", "Two cards."), captions.shown)
        captions.round(spoken = true)
        // The provider often writes the words out after the request they became.
        captions.heard("Start the top one")
        assertNull(captions.shown)
        captions.answered()
        captions.heard("And the next?")
        assertEquals(PhoneCallCaption("And the next?", ""), captions.shown)
    }

    @Test fun onlyAMessageSaidOnTheCallTakesTheWordsHeardAfterIt() {
        fun turn(json: String) = PhoneLastTurn.read(PhoneJson.parse(json))
        val typed = turn("""{"you":"Typed","askId":"a","reply":null}""")
        val said = turn("""{"you":"Start it","askId":"b","reply":null,"spoken":true,"previous":{"you":"Typed","reply":null}}""")
        val answered = turn("""{"you":"Start it","askId":"b","reply":{"text":"Started."},"spoken":true,"previous":{"you":"Typed","reply":null}}""")
        val bench = Bench()
        bench.connect()
        bench.push(PhoneCallLive.Heard("Start"))
        bench.call.turned(null, typed)
        assertNull(bench.call.shown.value.caption)
        bench.push(PhoneCallLive.Heard("Start it"))
        assertEquals(PhoneCallCaption("Start it", ""), bench.call.shown.value.caption)
        bench.call.turned(typed, said)
        bench.push(PhoneCallLive.Heard("Start it"))
        assertNull(bench.call.shown.value.caption)
        bench.push(PhoneCallLive.Said("Started."))
        bench.push(PhoneCallLive.Heard("Thanks"))
        bench.call.turned(said, answered)
        assertEquals(PhoneCallCaption("Thanks", ""), bench.call.shown.value.caption)
    }

    /** The frames as `src/shared/liveVoice.ts` writes them. */
    @Test fun readsWhatTheHomeSaysOnACall() {
        fun read(json: String) = PhoneCallLive.read(PhoneJson.parse(json))?.second
        assertEquals(PhoneCallLive.Connecting, read("""{"callId":"c","kind":"state","state":"connecting"}"""))
        assertEquals(PhoneCallLive.Ended("busy"), read("""{"callId":"c","kind":"state","state":"ended","ended":"busy"}"""))
        assertArrayEquals(byteArrayOf(1, 2), (read("""{"callId":"c","kind":"audio","pcm":"AQI="}""") as PhoneCallLive.Audio).pcm)
        assertEquals(PhoneCallLive.Cut, read("""{"callId":"c","kind":"cut"}"""))
        assertEquals(PhoneCallLive.Heard("Hi"), read("""{"callId":"c","kind":"words","who":"captain","text":"Hi"}"""))
        assertEquals(PhoneCallLive.Said("Aye"), read("""{"callId":"c","kind":"words","who":"first-mate","text":"Aye"}"""))
        assertEquals(PhoneCallLive.Working(2), read("""{"callId":"c","kind":"working","open":2}"""))
        assertEquals(
            PhoneCallLive.Move(PhoneVoiceMove("m", "cards.go-to", "release")),
            read("""{"callId":"c","kind":"move","moveId":"m","move":"cards.go-to","card":"release"}"""),
        )
        assertEquals(PhoneCallLive.Move(PhoneVoiceMove("m", "cards.next")), read("""{"callId":"c","kind":"move","moveId":"m","move":"cards.next"}"""))
        assertEquals(
            PhoneCallLive.Armed(PhoneCallArmed("card-footer", "merge")),
            read("""{"callId":"c","kind":"armed","cardId":"card-footer","actionId":"merge"}"""),
        )
        assertEquals(PhoneCallLive.Armed(null), read("""{"callId":"c","kind":"armed","cardId":null}"""))
        assertNull(read("""{"callId":"c","kind":"later"}"""))
        assertNull(read("""{"callId":"c","kind":"state","state":"later"}"""))
    }

    @Test fun aMessageSaidOnACallKeepsItsMark() {
        val turn = PhoneLastTurn.read(PhoneJson.parse("""{"you":"Start it","reply":null,"spoken":true,"previous":{"you":"Typed","reply":null}}"""))
        assertEquals(listOf(true, false), PhoneConversation.fallback(turn).map { it.spoken })
        assertTrue(PhoneConversationRound.read(PhoneJson.parse("""{"id":"1","at":1,"kind":"message","you":"Start it","spoken":true,"reply":null}""")).spoken)
    }
}
