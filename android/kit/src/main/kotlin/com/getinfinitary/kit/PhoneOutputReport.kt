package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A report of a model's words from the phone (docs/sharing.md, "A report of a model's words"): what is reported, why,
 * the facts the Report sheet lists before Send, and the one line under Send. The words themselves never enter a report,
 * so nothing here holds them.
 */
object PhoneOutputReport {
    /** Why a person reports, in the sheet's order; `raw` is the computer's word for it. */
    enum class Reason(val raw: String) {
        Offensive("offensive"), Sexual("sexual"), Violent("violent"), Other("other");

        val words: String get() = when (this) {
            Offensive -> PhoneMessages.`phoneReportOffensive`()
            Sexual -> PhoneMessages.`phoneReportSexual`()
            Violent -> PhoneMessages.`phoneReportViolent`()
            Other -> PhoneMessages.`phoneReportOther`()
        }
    }

    /** What is reported: a card a model wrote, by its id and author, or the first mate's reply on the strip. */
    sealed interface Target {
        data class Card(val cardId: String, val author: String) : Target
        data object Reply : Target

        /** The computer's shape for it (`outputReportTargetSchema`). */
        val json: JsonObject get() = when (this) {
            is Card -> PhoneJson.obj("place" to JsonPrimitive("card"), "cardId" to JsonPrimitive(cardId))
            Reply -> PhoneJson.obj("place" to JsonPrimitive("reply"))
        }

        /** Who wrote it as far as the phone knows before the computer says: a card's author, and a reply is the first mate's. */
        val writer: String get() = when (this) {
            is Card -> author
            Reply -> "firstmate"
        }
    }

    /** The kind of model that wrote it, as the computer names it: the app's own name for a provider, custom, or unknown. */
    sealed interface Model {
        data class Named(val name: String) : Model
        data object Custom : Model
        data object Unknown : Model
    }

    /** The computer's preview (`outputReportPreviewSchema`): who wrote it, the kind of model, and whether a report can go. */
    data class Preview(val writer: String, val model: Model, val sends: String) {
        companion object {
            fun read(value: JsonElement): Preview {
                val model = value["model"]
                return Preview(
                    writer = value["writer"].text ?: "firstmate",
                    model = when (model["kind"].text) {
                        "named" -> model["name"].text?.let(Model::Named) ?: Model.Unknown
                        "custom" -> Model.Custom
                        else -> Model.Unknown
                    },
                    sends = value["sends"].text ?: "yes",
                )
            }
        }
    }

    /** The one line under Send: why it waits, or how the send went. */
    enum class Line { OutOfReach, Update, Off, Nowhere, Sent, Failed, Sample }

    /** A card a model wrote can be reported; a card the app itself wrote cannot. */
    fun reportable(card: PhoneCard): Boolean = card.author == "firstmate" || card.author == "crewmate"

    /** The first mate's reply on the strip can be reported once it holds words a model wrote: no problem line, none withdrawn or interrupted. */
    fun reportable(reply: PhoneConversationRound.Reply?): Boolean =
        reply != null && reply.problem != true && reply.withdrawn != true && reply.interrupted != true

    /** The lines under What is sent, in the sheet's order: the reason, the place, the writer, the model and the phone. */
    fun facts(target: Target, preview: Preview?, computer: String): List<String> = listOf(
        PhoneMessages.`phoneReportFactReason`(),
        if (target is Target.Card) PhoneMessages.`phoneReportFactCard`() else PhoneMessages.`phoneReportFactReply`(),
        if ((preview?.writer ?: target.writer) == "crewmate") PhoneMessages.`phoneReportFactCrewmate`() else PhoneMessages.`phoneReportFactFirstmate`(),
        when (val model = preview?.model ?: Model.Unknown) {
            is Model.Named -> PhoneMessages.`phoneReportFactModel`(`model` = model.name)
            Model.Custom -> PhoneMessages.`phoneReportFactModelCustom`()
            Model.Unknown -> PhoneMessages.`phoneReportFactModelUnknown`()
        },
        PhoneMessages.`phoneReportFactDevice`(`computer` = computer),
    )

    /**
     * The line under Send. A sent report, or the sample's, stays said; otherwise why Send waits comes first (`waits`, the
     * session's reach and version), then what the preview or a send said of the computer, then a failed send.
     */
    fun line(waits: Line?, preview: Preview?, outcome: Line?): Line? = when {
        outcome == Line.Sent || outcome == Line.Sample -> outcome
        waits != null -> waits
        outcome == Line.Off || outcome == Line.Nowhere -> outcome
        preview?.sends == "off" -> Line.Off
        preview?.sends == "nowhere" -> Line.Nowhere
        else -> outcome
    }

    /** Whether Send is on: a reason picked, nothing sending, and the line neither final nor a reason to wait. */
    fun canSend(reason: Reason?, sending: Boolean, line: Line?): Boolean =
        reason != null && !sending && (line == null || line == Line.Failed)

    /** The line's words, naming the computer where they say where. */
    fun words(line: Line, computer: String): String = when (line) {
        Line.OutOfReach -> PhoneMessages.`phoneReportOutOfReach`(`computer` = computer)
        Line.Update -> PhoneMessages.`phoneReportUpdate`(`computer` = computer)
        Line.Off -> PhoneMessages.`phoneReportOff`(`computer` = computer)
        Line.Nowhere -> PhoneMessages.`phoneReportNowhere`(`computer` = computer)
        Line.Sent -> PhoneMessages.`phoneReportSent`()
        Line.Failed -> PhoneMessages.`phoneReportFailed`()
        Line.Sample -> PhoneMessages.`phoneReportSample`()
    }

    /** The computer's answer to a send (`outputReportAnswerSchema`) as the line it says. */
    fun outcome(value: JsonElement): Line = when (value["outcome"].text) {
        "sent" -> Line.Sent
        "off" -> Line.Off
        "nowhere" -> Line.Nowhere
        else -> Line.Failed
    }
}
