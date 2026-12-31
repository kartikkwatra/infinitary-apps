package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * A shared panel or runbook a card's finished change left ahead of its public copy (docs/listing-share.md, "Offered when a
 * change is finished"), as the computer stamps it on the card's `newVersions`: the line and the button the Mac's
 * `CardNewVersions` and the iPhone's `PhoneNewVersion` draw. The press starts the share task and answers nothing on the
 * card, and that task's own card asks before anything is public.
 */
data class PhoneNewVersion(
    val kind: String,
    val id: String,
    val name: String,
    val line: String,
    /** A share of it is already under way, so there is nothing to press. */
    val preparing: Boolean,
) {
    /** What the press asks of the computer (`inf:settings:share`). */
    fun ask(card: String): JsonElement = PhoneJson.obj("kind" to JsonPrimitive(kind), "id" to JsonPrimitive(id), "card" to JsonPrimitive(card))

    companion object {
        fun list(card: JsonElement?): List<PhoneNewVersion> = card["newVersions"].list.mapNotNull { offer ->
            val kind = offer["kind"].text ?: return@mapNotNull null
            val id = offer["id"].text ?: return@mapNotNull null
            val name = offer["name"].text ?: return@mapNotNull null
            val version = offer["version"].text ?: return@mapNotNull null
            val preparing = offer["preparing"].flag
            val line = if (preparing) PhoneMessages.`cardNewVersionSharing`(`name` = name)
                else PhoneMessages.`cardNewVersionChanged`(`name` = name, `version` = version)
            PhoneNewVersion(kind, id, name, line, preparing)
        }

        /** Why a press started nothing, in the Mac's words (`shareRefusal`), or null once the share began. */
        fun refusal(answer: JsonElement?): String? = when {
            answer["started"].flag -> null
            answer["why"].text == "runbook-off" -> PhoneMessages.`listingShareRunbookOff`(`runbook` = PhoneMessages.`settingsRunbookShareName`())
            answer["why"].text == "not-yours" -> PhoneMessages.`listingShareNotYours`()
            else -> PhoneMessages.`listingShareFailed`()
        }
    }
}
