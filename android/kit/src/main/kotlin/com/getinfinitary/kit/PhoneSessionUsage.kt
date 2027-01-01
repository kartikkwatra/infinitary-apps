package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/**
 * The usage events [PhoneSession] hands its computer (docs/sharing.md, "A phone's events"), for the session, which builds
 * one and is its only caller. Used on the session's one thread.
 */
internal class PhoneSessionUsage(
    private val version: String?,
    private val run: PhoneRunFacts?,
    private val scope: CoroutineScope,
    private val wall: () -> Long,
    private val inReach: () -> Boolean,
    private val full: () -> Boolean,
    private val invoke: suspend (JsonElement) -> Unit,
) {
    private val waiting = PhoneDiagnosticsQueue()
    private var takes = PhoneDiagnosticsQueue.Takes(emptySet())

    fun welcomed(changes: Set<String>) { takes = PhoneDiagnosticsQueue.Takes(changes) }

    /** One of the events the iPhone sends too: the app started, opened or joined, a message sent or a card answered. */
    fun note(event: PhoneDiagnosticEvent) {
        val run = run ?: return
        note(event, run.device(), level = null)
    }

    /** The level the crew scene settled at, which Android alone notes. */
    fun noteLevel(level: String, device: PhoneDiagnosticDevice) = note(PhoneDiagnosticEvent.`sceneLevel`, device, level)

    private fun note(event: PhoneDiagnosticEvent, device: PhoneDiagnosticDevice, level: String?) {
        if (version.isNullOrEmpty()) return
        waiting.note(event, device, level, wall())
        handOver()
    }

    /**
     * Hands every waiting event to a computer in reach. What it does not take, or everything while this phone may only
     * read from it, is dropped unsent. A lost answer is never sent again.
     */
    fun handOver() {
        if (version.isNullOrEmpty() || !inReach()) return
        if (!full()) { waiting.drop(); return }
        for (handed in waiting.handOver(version, takes, run)) {
            scope.launch {
                try {
                    invoke(handed.argument)
                    if (handed.tellsRun) run?.told()
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    // The computer refused it or its answer was lost: the last run's word is not told, so the next start says it.
                }
            }
        }
    }
}
