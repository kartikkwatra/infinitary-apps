package com.getinfinitary.kit

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * INF-23334: "how the previous run ended as one of a few fixed words (fine, crash, native crash, not responding, other,
 * unknown), from Android's own exit record".
 */
class PhoneLastRunTest {
    private val failures = mapOf(4 to "crash", 5 to "native_crash", 6 to "not_responding")

    /** Android's reasons to 16 as its reference lists them; a number past them is one a later Android adds. */
    @Test fun everyReasonIsOneFixedWord() {
        val fine = setOf(1, 3, 8, 10, 11, 14, 15, 16)
        for (reason in -1..40) {
            val expected = failures[reason] ?: when (reason) { 0 -> "unknown"; in fine -> "fine"; else -> "other" }
            assertEquals("reason $reason", expected, PhoneLastRun.word(reason).raw)
        }
    }

    /**
     * One start says the newest failure not yet told, and only with none how the newest run ended. Bounded check: every
     * record of up to four ended runs, each fine, crashed, natively crashed, not responding or of another build, with
     * every set of them already told.
     */
    @Test fun oneStartSaysTheNewestFailureNotYetTold() {
        val kinds = listOf(1 to true, 4 to true, 5 to true, 6 to true, 4 to false)
        for (length in 0..4) for (code in 0 until pow(kinds.size, length)) for (mask in 0 until (1 shl length)) {
            val runs = List(length) { at ->
                val (reason, same) = kinds[code / pow(kinds.size, at) % kinds.size]
                PhoneLastRun.Ended("run-$at", reason, same)
            }
            val told = runs.indices.filter { mask and (1 shl it) != 0 }.map { "run-$it" }.toSet()
            val left = runs.filterNot { it.id in told }
            val failed = left.firstOrNull { it.sameBuild && it.reason in failures }
            val expected = when {
                failed != null -> failures.getValue(failed.reason)
                left.isEmpty() || !left.first().sameBuild -> "unknown"
                else -> "fine"
            }
            val said = "${runs.map { it.reason to it.sameBuild }} told $told"
            assertEquals(said, expected, PhoneLastRun.word(runs, told).raw)
        }
    }

    /** What a person does in one run: nothing, joining, a message without opening the app, or opening it. */
    private val uses = listOf(
        emptyList(),
        listOf(PhoneDiagnosticEvent.`ftueJoined`),
        listOf(PhoneDiagnosticEvent.`messageSent`),
        listOf(PhoneDiagnosticEvent.`launch`, PhoneDiagnosticEvent.`opened`),
        listOf(PhoneDiagnosticEvent.`messageSent`, PhoneDiagnosticEvent.`launch`, PhoneDiagnosticEvent.`opened`),
    )

    private enum class Computer { ANSWERS, LOSES_THE_START, AWAY }

    /**
     * INF-23334: "The next start after a crash hands it over at once", counted from `ios_launch` alone (docs/sharing.md).
     * Every start a computer gets says crash exactly when a run crashed since the last start a computer answered.
     * Bounded check: every order of up to three runs, each with one of `uses`, a computer that answers, gets the start but
     * loses its answer, or is away, and a crash or an ordinary end; then a last start that is answered.
     */
    @Test fun everyStartSaysCrashExactlyWhenOneIsNotYetTold() {
        val runs = uses.flatMap { use -> Computer.entries.flatMap { computer -> listOf(4, 1).map { Triple(use, computer, it) } } }
        val last = Triple(uses[3], Computer.ANSWERS, 1)
        for (length in 0..3) for (code in 0 until pow(runs.size, length)) {
            val order = List(length) { runs[code / pow(runs.size, it) % runs.size] } + last
            val saved = object : PhoneSaved {
                val values = mutableMapOf<String, String?>()
                override fun read(key: String) = values[key]
                override fun write(key: String, value: String?) { values[key] = value }
            }
            var ended = emptyList<PhoneLastRun.Ended>()
            var untold = false
            order.forEachIndexed { at, (use, computer, end) ->
                val started = ArrayList<String?>()
                val facts = PhoneLastRun.facts(ended, saved, 36) { PhoneDiagnosticDevice.`android_phone` }
                val usage = PhoneSessionUsage(
                    "1.0.0", facts, CoroutineScope(Dispatchers.Unconfined), wall = { 0 },
                    inReach = { computer != Computer.AWAY }, full = { true },
                ) { event ->
                    if (event["name"].text != "ios_launch") return@PhoneSessionUsage
                    started += event["data"]["last_run"].text
                    if (computer == Computer.LOSES_THE_START) error("The answer was lost")
                }
                usage.welcomed(setOf(PhoneContract.androidSystem, PhoneContract.androidRunFacts))
                use.forEach(usage::note)
                val starts = PhoneDiagnosticEvent.`launch` in use && computer != Computer.AWAY
                assertEquals("run $at of $order", if (starts) listOf(untold) else emptyList(), started.map { it == "crash" })
                if (starts && computer == Computer.ANSWERS) untold = false
                if (end == 4) untold = true
                ended = listOf(PhoneLastRun.Ended("run-$at", end, true)) + ended
            }
        }
    }

    private fun pow(base: Int, exponent: Int): Int = (0 until exponent).fold(1) { product, _ -> product * base }
}
