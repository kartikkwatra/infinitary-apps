package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The phone's own usage events, as the iPhone's `PhoneDiagnosticsQueue` (docs/sharing.md, "A phone's events"): they wait
 * here, in memory only, until the computer is in reach, and go to that computer alone. The computer decides from its own
 * Diagnostics switch whether anything leaves, so the phone holds no switch, no install ID and no address but its
 * computer's.
 */
class PhoneDiagnosticsQueue {
    private class Waiting(val event: PhoneDiagnosticEvent, val device: PhoneDiagnosticDevice, val level: String?, val at: Long)

    /** One event as the computer's request reads it, and whether its answer means the last run's word was told. */
    class Handed(val argument: JsonElement, val tellsRun: Boolean)

    /**
     * What a computer takes, by the changes its welcome lists. Each reads a request strictly and refuses what it does not
     * know: the Android device kinds, the scene's level event, and the two facts of a use event.
     */
    class Takes(changes: Set<String>) {
        private val android = PhoneContract.androidSystem in changes
        private val level = android && PhoneContract.phoneSceneLevel in changes
        val runFacts = android && PhoneContract.androidRunFacts in changes

        fun takes(event: PhoneDiagnosticEvent) = if (event == PhoneDiagnosticEvent.`sceneLevel`) level else android
    }

    private val waiting = ArrayList<Waiting>()

    val count: Int get() = waiting.size

    /** `level` rides only the scene level event, which always carries it (`contract-changes/phone-scene-level.md`). */
    fun note(event: PhoneDiagnosticEvent, device: PhoneDiagnosticDevice, level: String?, atMillis: Long) {
        if (waiting.size >= HELD) return
        waiting += Waiting(event, device, level, atMillis)
    }

    /**
     * Every waiting event the computer takes, oldest first, leaving none: one is handed over once. A use event carries the
     * two facts of `run` to a computer that takes them, and to an older one goes as the iPhone's does, with the device
     * kind alone (`contract-changes/android-run-facts.md`).
     */
    fun handOver(version: String, takes: Takes, run: PhoneRunFacts?): List<Handed> {
        val handed = waiting.filter { takes.takes(it.event) }.map { w ->
            val facts = run?.takeIf { takes.runFacts && w.event != PhoneDiagnosticEvent.`sceneLevel` }
            val data = buildMap<String, JsonElement> {
                put("device", JsonPrimitive(w.device.raw))
                w.level?.let { put("level", JsonPrimitive(it)) }
                facts?.let {
                    put("android_api", JsonPrimitive(it.androidApi))
                    put("last_run", JsonPrimitive(it.lastRun.raw))
                }
            }
            Handed(
                PhoneJson.obj(
                    "name" to JsonPrimitive(w.event.raw),
                    "data" to JsonObject(data),
                    "version" to JsonPrimitive(version),
                    "at" to JsonPrimitive(w.at),
                ),
                // Crashes are counted from the start alone (docs/sharing.md), so no other event may use the word up.
                tellsRun = facts != null && w.event == PhoneDiagnosticEvent.`launch`,
            )
        }
        waiting.clear()
        return handed
    }

    /** The computer takes none of them, since this phone may only read from it. */
    fun drop() = waiting.clear()

    companion object {
        /** The most that wait while the computer is away, as many as the computer itself keeps; past it a new one is dropped. */
        const val HELD = 200
    }
}
